// PLAN-060 S3b, SPEC-060 §5.5 items 1-3, AC-10 (the operation half): private-team leak checks for
// `apiKey.*`, with test actors. Run on 2026-12-16 on Postgres 17: all passed.
// (Private-team leak tests are allowed during the hold; they may use Postgres.)
import { randomUUID } from 'node:crypto';
import { teamGroup, type Actor, type Role } from '@surface/domain';
import { ALL_OPERATIONS, createRegistry } from '@surface/operations';
import { drizzle } from 'drizzle-orm/node-postgres';
import { pino } from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createExecutor } from '../src/executor/execute.js';
import { HANDLERS } from '../src/handlers/index.js';
import { seedTeamWorkflow, teamWorkflow } from '../src/handlers/teams/seed.js';
import { syncRepo } from '../src/sync/repo.js';
import { FakeAttempts } from './auth-fakes.js';
import { createTestDatabase, type TestDatabase } from './db.js';
import { actorFor, captureLogs } from './helpers.js';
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
