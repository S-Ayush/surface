// PLAN-060 S3b, SPEC-060 §5.5 items 1-3, AC-10 (the operation half): private-team leak checks for
// `apiKey.*`, with test actors. Run on 2026-12-16 on Postgres 17: all passed.
// PLAN-060 S4 adds the last describe: the same items over HTTP with real keys and the file routes.
// (Private-team leak tests are allowed during the hold; they may use Postgres.)
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { teamGroup, type Actor, type Role } from '@surface/domain';
import { ALL_OPERATIONS, createRegistry } from '@surface/operations';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { newApiKeyToken } from '../src/auth/api-keys.js';
import { CredentialAuth, pgApiKeyStore } from '../src/auth/key-auth.js';
import { SessionAuth } from '../src/auth/sessions.js';
import { pgAuthStore } from '../src/auth/store.js';
import { uuidv7 } from '../src/db/uuidv7.js';
import { createExecutor } from '../src/executor/execute.js';
import { transactionRunner } from '../src/executor/transaction.js';
import { localBlobStore } from '../src/files/blob-store.js';
import { PG_FILE_STORE } from '../src/files/store.js';
import { Lifecycle } from '../src/lifecycle.js';
import { createLogger } from '../src/logger.js';
import { HANDLERS } from '../src/handlers/index.js';
import { seedTeamWorkflow, teamWorkflow } from '../src/handlers/teams/seed.js';
import { syncRepo } from '../src/sync/repo.js';
import { FakeAttempts } from './auth-fakes.js';
import { createTestDatabase, type TestDatabase } from './db.js';
import { actorFor, captureLogs, testConfig } from './helpers.js';
import { SEED_PASSWORD, seedFixture, type SeedFixture } from './seed.js';

let db: TestDatabase;
let seed: SeedFixture;
const secId = randomUUID();
const SEC_KEY = 'SEC';
/** Iris's key, limited to the private team, made again for every test. */
let keyId: string;

beforeAll(async () => {
  db = await createTestDatabase();
  seed = await seedFixture(db);
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const repo = syncRepo(drizzle({ client, casing: 'snake_case' }), new Date());
    const workflow = teamWorkflow(secId);
    await repo.insert('Team', {
      id: secId,
      key: SEC_KEY,
      name: 'Security',
      private: true,
      defaultStatusId: workflow.defaultStatusId,
      syncGroups: [],
    });
    await seedTeamWorkflow(repo, workflow);
    await repo.flush({});
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
});
beforeEach(async () => {
  keyId = randomUUID();
  await db.pool.query('DELETE FROM api_keys');
  await db.pool.query(
    `INSERT INTO api_keys (id, user_id, name, prefix, key_hash, permissions, team_ids)
     VALUES ($1, $2, 'k', 'sfc_leak', $3, ARRAY['read'], ARRAY[$4::uuid])`,
    [keyId, seed.users.iris, 'e'.repeat(64), secId],
  );
});
afterAll(async () => {
  await db.drop();
});

// Not `testExecutor`: its write-audit check needs the executor harness's fixture schema.
const executor = () =>
  createExecutor({
    pool: db.pool,
    registry: createRegistry(ALL_OPERATIONS),
    handlers: HANDLERS,
    allowInternal: false,
    log: pino({ level: 'info' }, captureLogs().stream),
    attempts: new FakeAttempts(),
    backoff: () => 0,
    publicUrl: 'https://surface.example.com',
  });

/** A signed-in actor who cannot see SEC. */
const outside = (id: string, role: Role): Actor => actorFor({ id, role });
/** The same actor as a member of SEC, who can. */
const inside = (id: string, role: Role): Actor =>
  actorFor({ id, role, memberships: [{ teamId: secId, private: true }] });

async function result(operation: string, input: object, actor: Actor): Promise<unknown> {
  const answer = await executor().execute(operation, input, actor);
  if (!answer.ok) throw new Error(`${operation}: ${answer.error.message}`);
  return answer.result;
}

describe('apiKey operations and private teams (permissions.md §5)', () => {
  it('control: the team id is listed for a caller who can see the team', async () => {
    // Without this, every "not.toContain(secId)" below could pass for the wrong reason.
    expect(inside(seed.users.iris, 'member').groups).toContain(teamGroup(secId));
    await expect(
      result('apiKey.list', {}, inside(seed.users.iris, 'member')),
    ).resolves.toMatchObject({ nodes: [{ id: keyId, teamAccess: 'limited', teamIds: [secId] }] });
    await expect(
      result('apiKey.listWorkspace', {}, inside(seed.users.me, 'admin')),
    ).resolves.toMatchObject({ nodes: [{ id: keyId, teamAccess: 'limited', teamIds: [secId] }] });
  });

  it('lists a key to its owner without a team they can no longer see', async () => {
    const answer = await result('apiKey.list', {}, outside(seed.users.iris, 'member'));
    expect(answer).toMatchObject({ nodes: [{ id: keyId, teamAccess: 'limited', teamIds: [] }] });
    expect(JSON.stringify(answer)).not.toContain(secId);
  });

  it('refuses a team the caller cannot see when creating a key, as NOT_FOUND worded like an unknown team', async () => {
    const member = { ...outside(seed.users.iris, 'member'), sessionId: randomUUID() };
    const run = (team: string) =>
      executor().execute(
        'apiKey.create',
        { name: 'k', teams: [team], currentPassword: SEED_PASSWORD },
        member,
      );
    const hidden = await run(SEC_KEY);
    const unknown = await run('NOPE');
    expect(hidden.ok).toBe(false);
    expect(hidden.ok ? '' : hidden.error.code).toBe('NOT_FOUND');
    expect(unknown.ok ? '' : unknown.error.code).toBe('NOT_FOUND');
    const words = (r: typeof hidden, v: string) => (r.ok ? '' : r.error.message.replace(v, '<v>'));
    expect(words(hidden, SEC_KEY)).toBe(words(unknown, 'NOPE'));
  });

  it('lists the limited key to an Admin outside the team, without the team’s id', async () => {
    const answer = await result('apiKey.listWorkspace', {}, outside(seed.users.me, 'admin'));
    expect(answer).toMatchObject({
      nodes: [{ id: keyId, teamAccess: 'limited', teamIds: [], owner: { id: seed.users.iris } }],
    });
    expect(JSON.stringify(answer)).not.toContain(secId);
  });

  it('lets an Admin revoke a key with a team they cannot see, and answers without that team', async () => {
    const answer = await result('apiKey.revoke', { key: keyId }, outside(seed.users.me, 'admin'));
    expect(answer).toMatchObject({ id: keyId, teamAccess: 'limited', teamIds: [] });
    expect(JSON.stringify(answer)).not.toContain(secId);
    const { rows } = await db.pool.query<{ revoked_at: Date | null; revoked_by_id: string | null }>(
      'SELECT revoked_at, revoked_by_id FROM api_keys WHERE id = $1',
      [keyId],
    );
    expect(rows[0]?.revoked_at).toBeInstanceOf(Date);
    expect(rows[0]?.revoked_by_id).toBe(seed.users.me);
  });

  it('answers another person’s key id the same as an unknown id, for a Member', async () => {
    const other = randomUUID();
    await db.pool.query(
      `INSERT INTO api_keys (id, user_id, name, prefix, key_hash) VALUES ($1, $2, 'o', 'sfc_othr', $3)`,
      [other, seed.users.me, 'd'.repeat(64)],
    );
    const member = outside(seed.users.iris, 'member');
    const unknownId = randomUUID();
    const a = await executor().execute('apiKey.revoke', { key: other }, member);
    const b = await executor().execute('apiKey.revoke', { key: unknownId }, member);
    expect(a.ok || b.ok).toBe(false);
    expect(a.ok ? '' : a.error.code).toBe('NOT_FOUND');
    expect(b.ok ? '' : b.error.code).toBe('NOT_FOUND');
    expect(a.ok ? '' : a.error.message.replace(other, '<id>')).toBe(
      b.ok ? '' : b.error.message.replace(unknownId, '<id>'),
    );
    const { rows } = await db.pool.query<{ revoked_at: Date | null }>(
      'SELECT revoked_at FROM api_keys WHERE id = $1',
      [other],
    );
    expect(rows[0]?.revoked_at).toBeNull();
  });
});

// =============================================================================================
// PLAN-060 S4, SPEC-060 §5.5 items 1 and 2, AC-10 and AC-17: a real key in a real request. The app
// is the real one over Postgres, with the executor and the file routes behind it.
// =============================================================================================
describe('a key over HTTP and private teams (permissions.md §5, AC-10, AC-17)', () => {
  const opsId = randomUUID();
  let app: FastifyInstance;
  let dataDir: string;
  let credentials: CredentialAuth;
  const issues = { eng: '', ops: '', sec: '' };
  const files: Record<'eng' | 'ops' | 'sec' | 'unclaimed', string> = {
    eng: '',
    ops: '',
    sec: '',
    unclaimed: '',
  };
  let membershipId: string;

  /** Iris's key row, with the token that signs in as it. */
  async function key(
    over: { permissions?: string[] | null; teams?: string[] | null } = {},
  ): Promise<string> {
    const { token, keyHash, prefix } = newApiKeyToken();
    await db.pool.query(
      `INSERT INTO api_keys (id, user_id, name, prefix, key_hash, permissions, team_ids)
       VALUES ($1, $2, 'http', $3, $4, $5, $6)`,
      [
        randomUUID(),
        seed.users.iris,
        prefix,
        keyHash,
        over.permissions === undefined ? null : over.permissions,
        over.teams === undefined ? null : over.teams,
      ],
    );
    return token;
  }
  const get = (token: string, issue: string) =>
    app.inject({
      method: 'POST',
      url: '/api/ops/issue.get',
      headers: { authorization: `Bearer ${token}` },
      payload: { input: { issue }, fields: ['identifier'] },
    });
  const download = (token: string, id: string, method: 'GET' | 'HEAD' = 'GET') =>
    app.inject({ method, url: `/files/${id}`, headers: { authorization: `Bearer ${token}` } });

  beforeAll(async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), 'surface-key-leak-'));
    const blobs = localBlobStore(path.join(dataDir, 'uploads'));
    const client = await db.pool.connect();
    try {
      await client.query('BEGIN');
      const repo = syncRepo(drizzle({ client, casing: 'snake_case' }), new Date());
      const workflow = teamWorkflow(opsId);
      await repo.insert('Team', {
        id: opsId,
        key: 'OPS',
        name: 'Operations',
        defaultStatusId: workflow.defaultStatusId,
        syncGroups: [],
      });
      await seedTeamWorkflow(repo, workflow);
      membershipId = randomUUID();
      await repo.insert('TeamMembership', {
        id: membershipId,
        teamId: secId,
        userId: seed.users.iris,
        syncGroups: [],
      });
      await repo.flush({});
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    // One issue in a public team Iris is limited away from (OPS), the private one (SEC) and ENG.
    const publicTeams = [seed.teams.eng, opsId];
    const irisInSec = actorFor({
      id: seed.users.iris,
      memberships: [{ teamId: secId, private: true }],
      publicTeams,
    });
    for (const [label, team] of [
      ['eng', 'ENG'],
      ['ops', 'OPS'],
      ['sec', 'SEC'],
    ] as const) {
      const made = await executor().execute(
        'issue.create',
        { team, title: `Leak ${label}` },
        irisInSec,
      );
      if (!made.ok) throw new Error(made.error.message);
      issues[label] = (made.result as { id: string }).id;
    }
    // One file on each issue and one nobody claimed, all Iris's.
    const upload = async (label: keyof typeof files, issueId: string | null) => {
      const writer = await db.pool.connect();
      try {
        const temp = await blobs.putStream(Readable.from([Buffer.from(`bytes of ${label}`)]));
        const id = uuidv7();
        await PG_FILE_STORE.insertUpload(writer, blobs, temp, {
          id,
          purpose: 'attachment',
          name: `${label}.bin`,
          mimeType: 'application/octet-stream',
          size: 9 + label.length,
          uploaderId: seed.users.iris,
          issueId,
          previewOf: null,
        });
        files[label] = id;
      } finally {
        writer.release();
      }
    };
    await upload('eng', issues.eng);
    await upload('ops', issues.ops);
    await upload('sec', issues.sec);
    await upload('unclaimed', null);

    const config = testConfig({ dataDir });
    const lifecycle = new Lifecycle();
    const store = pgAuthStore(db.pool);
    const sessions = new SessionAuth(store);
    credentials = new CredentialAuth(sessions, pgApiKeyStore(db.pool));
    app = await buildApp({
      config,
      lifecycle,
      logger: createLogger(config, captureLogs().stream),
      auth: {
        auth: sessions,
        credentials,
        store,
        attempts: new FakeAttempts(),
        withTransaction: transactionRunner(db.pool),
      },
      ops: {
        registry: createRegistry(ALL_OPERATIONS),
        resolveActor: credentials.resolveActor,
        createExecutor: () => executor(),
      },
    });
    lifecycle.markReady();
  });
  afterAll(async () => {
    await app?.close();
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
  });
  beforeEach(async () => {
    await db.pool.query('DELETE FROM api_keys');
  });

  it('control: a key for all teams reads the private team’s issue and file while its owner is a member', async () => {
    const token = await key();
    for (const [issue, file] of [
      ['SEC-1', files.sec],
      ['ENG-5', files.eng],
      ['OPS-1', files.ops],
    ] as const) {
      expect((await get(token, issue)).statusCode).toBe(200);
      expect((await download(token, file)).statusCode).toBe(200);
    }
    expect((await download(token, files.unclaimed)).statusCode).toBe(200);
  });

  it('item 1: after the owner leaves the private team, the next request gets NOT_FOUND worded as for an unknown id', async () => {
    const token = await key();
    expect((await get(token, 'SEC-1')).statusCode).toBe(200);
    await db.pool.query('DELETE FROM team_memberships WHERE id = $1', [membershipId]);
    try {
      const hidden = await get(token, 'SEC-1');
      const unknown = await get(token, 'SEC-999');
      expect(hidden.statusCode).toBe(404);
      expect(unknown.statusCode).toBe(404);
      const words = (body: string, id: string) =>
        (JSON.parse(body) as { error: { message: string } }).error.message.replace(id, '<id>');
      expect(words(hidden.body, 'SEC-1')).toBe(words(unknown.body, 'SEC-999'));
      expect((await download(token, files.sec)).statusCode).toBe(404);
      expect((await download(token, files.sec, 'HEAD')).statusCode).toBe(404);
      // A public team and the owner's own unclaimed upload are still theirs.
      expect((await get(token, 'ENG-5')).statusCode).toBe(200);
      expect((await download(token, files.unclaimed)).statusCode).toBe(200);
    } finally {
      await db.pool.query(
        `INSERT INTO team_memberships (id, team_id, user_id, sync_groups) VALUES ($1, $2, $3, '{}')`,
        [membershipId, secId, seed.users.iris],
      );
    }
  });

  it('item 2: a key limited to ENG reaches no other team, public or private, by issue or by file', async () => {
    const token = await key({ teams: [seed.teams.eng] });
    expect((await get(token, 'ENG-5')).statusCode).toBe(200);
    expect((await download(token, files.eng)).statusCode).toBe(200);
    for (const [issue, file] of [
      ['OPS-1', files.ops],
      ['SEC-1', files.sec],
    ] as const) {
      expect((await get(token, issue)).statusCode).toBe(404);
      expect((await download(token, file)).statusCode).toBe(404);
    }
    // An unclaimed upload belongs to no team, so a limited key never reads it.
    expect((await download(token, files.unclaimed)).statusCode).toBe(404);
  });

  it('item 2: a key whose only team is not visible reaches nothing, and never becomes a key for all teams', async () => {
    const token = await key({ teams: [randomUUID()] });
    for (const issue of ['ENG-5', 'OPS-1', 'SEC-1']) {
      expect((await get(token, issue)).statusCode).toBe(404);
    }
    for (const file of Object.values(files)) {
      expect((await download(token, file)).statusCode).toBe(404);
    }
  });

  it('refuses a download to a key that can only create, before any lookup', async () => {
    const token = await key({ permissions: ['create_issues'] });
    const res = await download(token, files.eng);
    expect(res.statusCode).toBe(403);
    expect(JSON.stringify(res.json())).not.toContain('ENG');
  });

  it('answers a revoked key, and the key of a deactivated owner, 401 from the next request', async () => {
    const token = await key();
    expect((await get(token, 'ENG-5')).statusCode).toBe(200);
    await db.pool.query('UPDATE users SET active = false WHERE id = $1', [seed.users.iris]);
    try {
      expect((await get(token, 'ENG-5')).statusCode).toBe(401);
      expect((await download(token, files.eng)).statusCode).toBe(401);
    } finally {
      await db.pool.query('UPDATE users SET active = true WHERE id = $1', [seed.users.iris]);
    }
    expect((await get(token, 'ENG-5')).statusCode).toBe(200);
    await db.pool.query('UPDATE api_keys SET revoked_at = now()');
    expect((await get(token, 'ENG-5')).statusCode).toBe(401);
    expect((await download(token, files.eng)).statusCode).toBe(401);
  });

  it('writes lastUsedAt through the real store, once for several requests', async () => {
    const token = await key();
    await get(token, 'ENG-5');
    await get(token, 'ENG-5');
    await credentials.settled();
    const { rows } = await db.pool.query<{ last_used_at: Date | null }>(
      'SELECT last_used_at FROM api_keys',
    );
    expect(rows[0]?.last_used_at).toBeInstanceOf(Date);
  });
});
