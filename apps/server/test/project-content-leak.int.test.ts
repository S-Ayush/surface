// PLAN-045 S1 leak test (SPEC-045 §5.3 item 4, AC-9; permissions.md §5 "`/sync/content`";
// CLAUDE.md rule 4; not held, plans README §6). For a user outside private SEC (a Member and an
// Admin), `/sync/content` leaves a private project out exactly like an unknown id, as it does a
// document (no model until PLAN-043), and API keys stay refused. A SEC member gets the overview.
import { randomUUID } from 'node:crypto';
import type { Actor } from '@surface/domain';
import {
  contentParent,
  ContentStreamReader,
  encodeContentQuery,
  NdjsonDecoder,
  type ContentFrame,
  type ContentParent,
} from '@surface/sync-protocol';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { uuidv7 } from '../src/db/uuidv7.js';
import type { Executor } from '../src/executor/execute.js';
import { Lifecycle } from '../src/lifecycle.js';
import { createLogger } from '../src/logger.js';
import { syncRegistry } from '../src/sync/registry.js';
import { syncRepo, type Repo } from '../src/sync/repo.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor, captureLogs, headerActor, testConfig } from './helpers.js';

let h: ExecutorHarness;
let executor: Executor;
let app: FastifyInstance;
const registry = syncRegistry({ includeFixtures: true });
const ana = randomUUID(); // a Member of ENG only
const zoe = randomUUID(); // an Admin, member of ENG only
const sam = randomUUID(); // the only member of private SEC
let anaActor: Actor;
let zoeActor: Actor;
let samActor: Actor;
let keyActor: Actor;

const secProject = uuidv7();
const engProject = uuidv7();
const SECRET = 'Nightjar acquisition';

/** One committed transaction through the repo, as the executor runs it. */
async function transaction(write: (repo: Repo) => Promise<unknown>): Promise<void> {
  const client = await h.pool.connect();
  try {
    await client.query('BEGIN');
    const repo = syncRepo(drizzle({ client, casing: 'snake_case' }), new Date());
    await write(repo);
    await repo.flush({});
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function ok(operation: string, input: object, actor: Actor): Promise<unknown> {
  const result = await executor.execute(operation, input, actor);
  if (!result.ok) throw new Error(`${operation}: ${result.error.message}`);
  return result.result;
}

beforeAll(async () => {
  h = await executorHarness();
  await transaction(async (repo) => {
    for (const [id, name] of [
      [ana, 'ana'],
      [zoe, 'zoe'],
      [sam, 'sam'],
    ] as const) {
      await repo.insert('User', {
        id,
        email: `${name}@example.com`,
        name,
        displayName: name,
        role: name === 'zoe' ? 'admin' : 'member',
        syncGroups: [],
      });
    }
    for (const [teamId, userId] of [
      [h.teams.eng, ana],
      [h.teams.eng, zoe],
      [h.teams.sec, sam],
    ] as const) {
      await repo.insert('TeamMembership', { id: randomUUID(), teamId, userId, syncGroups: [] });
    }
  });
  // Every user sees public ENG (SPEC-011 §5.6), as the session store says.
  const publicTeams = [h.teams.eng];
  anaActor = actorFor({
    id: ana,
    memberships: [{ teamId: h.teams.eng, private: false }],
    publicTeams,
  });
  zoeActor = actorFor({
    id: zoe,
    role: 'admin',
    memberships: [{ teamId: h.teams.eng, private: false }],
    publicTeams,
  });
  samActor = actorFor({
    id: sam,
    memberships: [{ teamId: h.teams.sec, private: true }],
    publicTeams,
  });
  keyActor = actorFor(
    {
      id: zoe,
      role: 'admin',
      memberships: [{ teamId: h.teams.eng, private: false }],
      publicTeams,
    },
    {
      kind: 'api',
      apiKey: {
        id: 'key-1',
        permissions: ['read'],
        teamIds: [h.teams.eng],
        allowDestructive: false,
      },
    },
  );

  executor = testExecutor(h.pool).executor;
  await ok('project.create', { id: secProject, name: SECRET, team: 'SEC' }, samActor);
  await ok('project.create', { id: engProject, name: 'Public project', team: 'ENG' }, anaActor);

  const config = testConfig();
  const lifecycle = new Lifecycle();
  app = await buildApp({
    config,
    lifecycle,
    logger: createLogger(config, captureLogs().stream),
    sync: {
      pool: h.pool,
      registry,
      resolveActor: headerActor({
        outsider: anaActor,
        admin: zoeActor,
        member: samActor,
        key: keyActor,
      }),
    },
  });
  lifecycle.markReady();
}, 120_000);
afterAll(async () => {
  await app.close();
  await h.close();
});

type Who = 'outsider' | 'admin' | 'member';
const userOf = (who: Who) => ({ outsider: ana, admin: zoe, member: sam })[who];

// ---------------------------------------------------------------------------------------------
// GET /sync/content

async function content(who: Who | 'key', parents: readonly ContentParent[]) {
  const res = await app.inject({
    url: `/sync/content?${encodeContentQuery({
      parents,
      userId: userOf(who === 'key' ? 'admin' : who),
      schemaHash: registry.schemaHash,
    })}`,
    headers: { 'x-test-actor': who },
  });
  if (res.statusCode !== 200) return { status: res.statusCode, body: res.body, frames: [] };
  const decoder = new NdjsonDecoder();
  const reader = new ContentStreamReader(parents);
  const frames: ContentFrame[] = [
    ...decoder.push(new Uint8Array(res.rawPayload)),
    ...decoder.end(),
  ].map((value) => reader.read(value));
  reader.finish();
  return { status: 200, body: res.body, frames };
}

const project = (id: string) => contentParent('project', id);

describe('/sync/content for a private project (SPEC-045 AC-9)', () => {
  it.each<Who>(['outsider', 'admin'])(
    'answers the %s exactly as for a project or document that does not exist',
    async (who) => {
      const hidden = await content(who, [project(secProject)]);
      const missing = await content(who, [project(uuidv7())]);
      const document = await content(who, [contentParent('document', uuidv7())]);
      expect(hidden.status).toBe(200);
      expect(hidden.body).toBe(missing.body);
      expect(hidden.body).toBe(document.body);
      expect(hidden.frames[0]).toMatchObject({ t: 'meta', parents: [], rows: 0 });
    },
  );

  it.each<Who>(['outsider', 'admin'])(
    'gives the %s the visible project of a mix and nothing of SEC',
    async (who) => {
      const { frames, body } = await content(who, [project(secProject), project(engProject)]);
      expect(frames[0]).toMatchObject({ parents: [project(engProject)], rows: 1 });
      expect(body).not.toContain(secProject);
      expect(body).not.toContain(h.teams.sec);
      expect(body).not.toContain(SECRET);
    },
  );

  it('gives a SEC member the private project’s overview', async () => {
    const { frames } = await content('member', [project(secProject)]);
    expect(frames[0]).toMatchObject({ parents: [project(secProject)], rows: 1 });
    expect(frames[1]).toMatchObject({ t: 'row', m: 'ProjectContent' });
  });

  it('refuses an API key before reading anything', async () => {
    const { status, body } = await content('key', [project(engProject)]);
    expect(status).toBe(403);
    expect(body).not.toContain(engProject);
  });
});
