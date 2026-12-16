// PLAN-023 S10 leak test (SPEC-023 §4.5, AC-28; permissions.md §5 "Recents"; not held, plans README
// §6). A recent is in its owner's `user:<id>` group only, whatever it points at, and recording one
// is no way to learn that an issue of a private team exists.
//
// Written while test runs are paused: not run yet, and not mutation-checked.
import { randomUUID } from 'node:crypto';
import type { Actor } from '@surface/domain';
import { decodeBootstrapFrame, NdjsonDecoder, type BootstrapFrame } from '@surface/sync-protocol';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { Executor } from '../src/executor/execute.js';
import { Lifecycle } from '../src/lifecycle.js';
import { createLogger } from '../src/logger.js';
import { syncRegistry } from '../src/sync/registry.js';
import { syncRepo, type Repo } from '../src/sync/repo.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor, captureLogs, headerActor, testConfig } from './helpers.js';

let h: ExecutorHarness;
let app: FastifyInstance;
let executor: Executor;
const registry = syncRegistry({ includeFixtures: true });

const ana = randomUUID(); // member of ENG and of private SEC
const bob = randomUUID(); // member of ENG only
const root = randomUUID(); // Admin, not a member of SEC
const actors: Record<string, Actor> = {};
let secIssue = '';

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

const as = (name: string): Actor => {
  const actor = actors[name];
  if (actor === undefined) throw new Error(`no actor ${name}`);
  return actor;
};

function idIn(output: unknown, key: string): string {
  if (typeof output !== 'object' || output === null) throw new Error('no output');
  const inner: unknown = Reflect.get(output, key) ?? output;
  if (typeof inner !== 'object' || inner === null) throw new Error(`no ${key}`);
  const id: unknown = Reflect.get(inner, 'id');
  if (typeof id !== 'string') throw new Error(`no ${key}.id`);
  return id;
}

async function record(name: string, target: unknown): Promise<string> {
  const result = await executor.execute('recent.record', { target }, as(name));
  if (!result.ok) throw new Error(`recent.record failed: ${result.error.message}`);
  return idIn(result.result, 'recent');
}

async function recentsInBootstrap(name: string): Promise<string[]> {
  const res = await app.inject({
    url: `/sync/bootstrap?userId=${as(name).userId ?? ''}`,
    headers: { 'x-test-actor': name },
  });
  expect(res.statusCode).toBe(200);
  const decoder = new NdjsonDecoder();
  return [...decoder.push(new Uint8Array(res.rawPayload)), ...decoder.end()]
    .map(decodeBootstrapFrame)
    .filter((f): f is Extract<BootstrapFrame, { t: 'row' }> => f.t === 'row')
    .filter((f) => f.m === 'Recent')
    .map((f) => String(f.d.id))
    .sort();
}

beforeAll(async () => {
  h = await executorHarness();
  executor = testExecutor(h.pool).executor;
  await transaction(async (repo) => {
    for (const [id, name, role] of [
      [ana, 'ana', 'member'],
      [bob, 'bob', 'member'],
      [root, 'root', 'admin'],
    ] as const) {
      await repo.insert('User', {
        id,
        email: `${name}@example.com`,
        name,
        displayName: name,
        role,
      });
    }
    await repo.insert('TeamMembership', { id: randomUUID(), teamId: h.teams.sec, userId: ana });
    await repo.insert('TeamMembership', { id: randomUUID(), teamId: h.teams.eng, userId: ana });
    await repo.insert('TeamMembership', { id: randomUUID(), teamId: h.teams.eng, userId: bob });
  });
  const eng = { teamId: h.teams.eng, private: false };
  const sec = { teamId: h.teams.sec, private: true };
  actors['ana'] = actorFor({ id: ana, memberships: [eng, sec] });
  actors['bob'] = actorFor({ id: bob, memberships: [eng] });
  actors['root'] = actorFor({ id: root, role: 'admin', memberships: [] });

  const created = await executor.execute(
    'issue.create',
    { team: 'SEC', title: 'Rotate the signing keys' },
    as('ana'),
  );
  if (!created.ok) throw new Error(`issue.create failed: ${created.error.message}`);
  secIssue = idIn(created.result, 'issue');

  const config = testConfig();
  const lifecycle = new Lifecycle();
  const logger = createLogger(config, captureLogs().stream);
  app = await buildApp({
    config,
    lifecycle,
    logger,
    sync: { pool: h.pool, registry, resolveActor: headerActor(actors) },
  });
  lifecycle.markReady();
});

afterAll(async () => {
  await app.close();
  await h.close();
});

describe('recording', () => {
  it.each(['bob', 'root'])(
    'answers %s the same for a private team’s issue and for one that doesn’t exist',
    async (name) => {
      const unknownId = randomUUID();
      const hidden = await executor.execute(
        'recent.record',
        { target: { issue: secIssue } },
        as(name),
      );
      const unknown = await executor.execute(
        'recent.record',
        { target: { issue: unknownId } },
        as(name),
      );
      if (hidden.ok || unknown.ok) throw new Error('expected both to be refused');
      expect(hidden.error.code).toBe('NOT_FOUND');
      expect(unknown.error.code).toBe('NOT_FOUND');
      expect(hidden.error.message.replaceAll(secIssue, 'X')).toBe(
        unknown.error.message.replaceAll(unknownId, 'X'),
      );
      const { rows } = await h.pool.query('SELECT id FROM recents WHERE user_id = $1', [
        as(name).userId,
      ]);
      expect(rows).toEqual([]);
    },
  );
});

describe('who holds a recent', () => {
  it('is its owner alone, in the row’s groups and in bootstrap', async () => {
    const issue = await record('ana', { issue: secIssue });
    const person = await record('ana', { user: bob });
    const command = await record('ana', { command: 'issue:create' });
    const { rows } = await h.pool.query<{ sync_groups: string[] }>(
      'SELECT sync_groups FROM recents WHERE user_id = $1',
      [ana],
    );
    expect(rows.map((row) => row.sync_groups)).toEqual(Array(3).fill([`user:${ana}`]));
    expect(await recentsInBootstrap('ana')).toEqual([issue, person, command].sort());
    expect(await recentsInBootstrap('bob')).toEqual([]);
    expect(await recentsInBootstrap('root')).toEqual([]);
  });

  it('logs every change of it, a cap eviction included, in the owner’s group only', async () => {
    for (let i = 0; i < 21; i += 1) await record('bob', { command: `test:c${String(i)}` });
    // Bob records only commands here, and only his evictions have deleted anything.
    const { rows } = await h.pool.query<{ groups: string[] }>(
      `SELECT groups FROM sync_log WHERE model = 'Recent' AND action = 'D'`,
    );
    expect(rows).toEqual([{ groups: [`user:${bob}`] }]);
  });
});

describe('removing', () => {
  it('answers for someone else’s entry as for an unknown id, and deletes nothing', async () => {
    const mine = await record('ana', { command: 'view:open' });
    const unknownId = randomUUID();
    const theirs = await executor.execute('recent.remove', { recent: mine }, as('bob'));
    const unknown = await executor.execute('recent.remove', { recent: unknownId }, as('bob'));
    expect(theirs.ok).toBe(unknown.ok);
    if (!theirs.ok && !unknown.ok) {
      expect(theirs.error.message.replaceAll(mine, 'X')).toBe(
        unknown.error.message.replaceAll(unknownId, 'X'),
      );
    }
    const { rows } = await h.pool.query('SELECT id FROM recents WHERE id = $1', [mine]);
    expect(rows).toHaveLength(1);
  });
});

describe('logs (rule 6)', () => {
  it('hold no issue title when a recent is recorded or refused', async () => {
    const logs = captureLogs();
    const { executor: logged } = testExecutor(h.pool, {
      log: pino({ level: 'trace' }, logs.stream),
    });
    await logged.execute('recent.record', { target: { issue: secIssue } }, as('ana'));
    await logged.execute('recent.record', { target: { issue: secIssue } }, as('bob'));
    expect(logs.text()).toContain('recent.record');
    expect(logs.text()).not.toContain('Rotate the signing keys');
  });
});
