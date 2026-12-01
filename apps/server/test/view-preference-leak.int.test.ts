// PLAN-021 S5 leak test (SPEC-021 §5.3, AC-31; permissions.md §5 "View preferences"). NOT RUN (M2
// test pause), and it can't pass until the `view_preferences` migration exists (M6 060 S3a). Rows
// are written through the repo, as the real handler will, because `viewPreference.set` is blocked
// until S7a's loader exists. A preference is in its owner's `user:<id>` group only:
// - another user, a member of the same team included, never gets the row or its id, in bootstrap
//   or in a catch-up;
// - the owner's own rows reach her, in her group only;
// - a preference for private team SEC kept after its owner left SEC holds only what she sent.
//
// Mutation to check: with `ViewPreference.groupsOf` adding `workspace` or the target's
// `team:<id>`, every test fails.
import { randomUUID } from 'node:crypto';
import type { Actor } from '@surface/domain';
import { DEFAULT_VIEW_STATE } from '@surface/domain';
import {
  decodeBootstrapFrame,
  decodeServerMessage,
  encodeSocketConnectParams,
  NdjsonDecoder,
  SOCKET_PATH,
  type BootstrapFrame,
  type DeltaPacket,
  type DeltasMessage,
} from '@surface/sync-protocol';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { Lifecycle } from '../src/lifecycle.js';
import { createLogger } from '../src/logger.js';
import { pgSyncLogSource } from '../src/sync/hub-source.js';
import { SyncHub } from '../src/sync/hub.js';
import { syncRegistry } from '../src/sync/registry.js';
import { syncRepo, type Repo } from '../src/sync/repo.js';
import { executorHarness, type ExecutorHarness } from './executor.js';
import { actorFor, captureLogs, headerActor, testConfig } from './helpers.js';

let h: ExecutorHarness;
let app: FastifyInstance;
let hub: SyncHub;
let socketUrl: string;
const registry = syncRegistry({ includeFixtures: true });
const ana = randomUUID(); // in ENG and private SEC, then leaves SEC
const sam = randomUUID(); // in SEC, stays
const bob = randomUUID(); // in ENG only
let anaMembership = '';
let afterSetup = 0;
const actors: Record<string, Actor> = {};
const viewId = randomUUID();
const labelId = randomUUID();
const prefIds: string[] = [];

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
async function head(): Promise<number> {
  const { rows } = await h.pool.query<{ last: string }>(
    'SELECT last_sync_id AS last FROM sync_state',
  );
  return Number(rows[0]?.last);
}

beforeAll(async () => {
  h = await executorHarness();
  anaMembership = randomUUID();
  await transaction(async (repo) => {
    for (const [id, name] of [
      [ana, 'ana'],
      [bob, 'bob'],
      [sam, 'sam'],
    ] as const) {
      await repo.insert('User', { id, email: `${name}@example.com`, name, displayName: name });
    }
    await repo.insert('TeamMembership', { id: anaMembership, teamId: h.teams.sec, userId: ana });
    await repo.insert('TeamMembership', { id: randomUUID(), teamId: h.teams.eng, userId: ana });
    await repo.insert('TeamMembership', { id: randomUUID(), teamId: h.teams.eng, userId: bob });
    await repo.insert('TeamMembership', { id: randomUUID(), teamId: h.teams.sec, userId: sam });
  });
  afterSetup = await head();
  const eng = { teamId: h.teams.eng, private: false };
  const sec = { teamId: h.teams.sec, private: true };
  actors['ana'] = actorFor({ id: ana, memberships: [eng, sec] });
  actors['anaLeft'] = actorFor({ id: ana, memberships: [eng] });
  actors['bob'] = actorFor({ id: bob, memberships: [eng] });
  actors['sam'] = actorFor({ id: sam, memberships: [sec] });
  const base = { userId: ana, teamId: null, viewId: null, labelId: null, tab: null };
  await transaction(async (repo) => {
    const targets = [
      { target: 'team' as const, teamId: h.teams.sec, tab: 'all' },
      { target: 'view' as const, viewId },
      { target: 'label' as const, labelId },
      { target: 'myIssues' as const, tab: 'assigned' },
    ];
    for (const t of targets) {
      const id = randomUUID();
      prefIds.push(id);
      await repo.insert('ViewPreference', { id, ...base, ...t, display: DEFAULT_VIEW_STATE });
    }
  });
  const config = testConfig();
  const lifecycle = new Lifecycle();
  const logger = createLogger(config, captureLogs().stream);
  hub = new SyncHub({
    source: pgSyncLogSource({
      pool: h.pool,
      listenClient: () => new pg.Client({ connectionString: h.db.url }),
    }),
    registry,
    log: logger,
  });
  app = await buildApp({
    config,
    lifecycle,
    logger,
    sync: { pool: h.pool, registry, resolveActor: headerActor(actors), hub },
  });
  await hub.start();
  lifecycle.markReady();
  socketUrl = (await app.listen({ port: 0, host: '127.0.0.1' })).replace(/^http/, 'ws');
});
afterAll(async () => {
  await hub.stop();
  await app.close();
  await h.close();
});

const userOf = (actor: string) => actors[actor]?.userId ?? '';
function connect(actor: string, since: number) {
  const raw: string[] = [];
  const deltas: DeltasMessage[] = [];
  const query = encodeSocketConnectParams({
    since,
    clientId: randomUUID(),
    userId: userOf(actor),
    schemaHash: registry.schemaHash,
  });
  const socket = new WebSocket(`${socketUrl}${SOCKET_PATH}?${query}`, {
    headers: { 'x-test-actor': actor },
  });
  socket.addEventListener('message', (event) => {
    if (typeof event.data !== 'string') throw new Error('binary frame');
    raw.push(event.data);
    const message = decodeServerMessage(event.data);
    if (message.t === 'deltas') deltas.push(message);
  });
  return {
    text: () => raw.join('\n'),
    packets: () => deltas.flatMap((m) => m.packets),
    close: () => socket.close(),
  };
}
async function eventually(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('condition not met in 5 s');
    await new Promise((resolve) => setImmediate(resolve));
  }
}
type RowPacket = Exclude<DeltaPacket, { readonly a: 'G' }>;
const prefPackets = (packets: readonly DeltaPacket[]): RowPacket[] =>
  packets.filter((p): p is RowPacket => p.a !== 'G' && p.m === 'ViewPreference');
async function bootstrapRows(actor: string) {
  const res = await app.inject({
    url: `/sync/bootstrap?userId=${userOf(actor)}`,
    headers: { 'x-test-actor': actor },
  });
  expect(res.statusCode).toBe(200);
  const decoder = new NdjsonDecoder();
  return [...decoder.push(new Uint8Array(res.rawPayload)), ...decoder.end()]
    .map(decodeBootstrapFrame)
    .filter((f): f is Extract<BootstrapFrame, { t: 'row' }> => f.t === 'row');
}
async function markFor(...userIds: string[]): Promise<string> {
  const marker = randomUUID();
  await transaction((repo) =>
    repo.insert('DebugItem', {
      id: marker,
      title: 'Marker',
      syncGroups: userIds.map((id) => `user:${id}`),
    }),
  );
  return marker;
}

describe('bootstrap', () => {
  it('holds only the user’s own preferences, never a teammate’s', async () => {
    for (const other of ['bob', 'sam']) {
      const rows = await bootstrapRows(other);
      expect(rows.filter((r) => r.m === 'ViewPreference')).toEqual([]);
      const text = JSON.stringify(rows);
      for (const id of prefIds) expect(text).not.toContain(id);
    }
    const mine = await bootstrapRows('ana');
    expect(
      mine
        .filter((r) => r.m === 'ViewPreference')
        .map((r) => r.d.id)
        .sort(),
    ).toEqual([...prefIds].sort());
  });
});

describe('catch-up', () => {
  it('gives another user none, and the owner hers in her own group only', async () => {
    const marker = await markFor(ana, bob, sam);
    const bobC = connect('bob', afterSetup);
    const samC = connect('sam', afterSetup);
    const anaC = connect('ana', afterSetup);
    try {
      await eventually(() => [bobC, samC, anaC].every((c) => c.text().includes(marker)));
      for (const other of [bobC, samC]) {
        expect(prefPackets(other.packets())).toEqual([]);
        for (const id of prefIds) expect(other.text()).not.toContain(id);
      }
      const mine = prefPackets(anaC.packets());
      expect(mine.length).toBe(prefIds.length);
      for (const p of mine) {
        if (p.a !== 'D') expect(p.d['groups'] ?? [`user:${ana}`]).toEqual([`user:${ana}`]);
      }
    } finally {
      for (const c of [bobC, samC, anaC]) c.close();
    }
  });
});

describe('a preference for private team SEC after its owner left SEC', () => {
  it('stays the owner’s, holds no row of SEC, and reaches no SEC member', async () => {
    await transaction((repo) => repo.purge('TeamMembership', anaMembership));
    const { rows } = await h.pool.query<{ sync_groups: string[] }>(
      'SELECT sync_groups FROM view_preferences WHERE user_id = $1',
      [ana],
    );
    for (const r of rows) expect(r.sync_groups).toEqual([`user:${ana}`]);
    const owner = await bootstrapRows('anaLeft');
    const secRows = owner.filter(
      (r) => r.m !== 'ViewPreference' && JSON.stringify(r.d).includes(h.teams.sec),
    );
    expect(secRows).toEqual([]);
    const teammate = await bootstrapRows('sam');
    expect(teammate.filter((r) => r.m === 'ViewPreference')).toEqual([]);
  });
});
