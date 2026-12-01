// PLAN-021 S4 leak test (SPEC-021 §5.1, permissions.md §5 "Views"): the sync groups the repo
// gives `CustomView` and `ViewDefault`, and who receives them in bootstrap.
// - a workspace view goes to everyone; a public team's view to everyone; a private team's view
//   to its members only; a personal view to its owner's `user:` group ONLY, so not even an Admin
//   who isn't the owner gets it, and not even in the `sync_log`;
// - a `ViewDefault` has its team's groups;
// - changing a view's scope regroups it (the old audience gets a delete, SPEC-002 §4.3).
//
// Mutation to check (NOBODY HAS RUN THIS TEST or shown it fails with the change; the migration
// hasn't run on Postgres either): in `customViewGroups` (packages/domain/src/model/view-models.ts)
// make the `personal` case also return `workspace`. The personal-view and Admin tests fail.
import { randomUUID } from 'node:crypto';
import { decodeBootstrapFrame, NdjsonDecoder, type BootstrapFrame } from '@surface/sync-protocol';
import { DEFAULT_VIEW_STATE } from '@surface/domain';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { Lifecycle } from '../src/lifecycle.js';
import { createLogger } from '../src/logger.js';
import { syncRegistry } from '../src/sync/registry.js';
import { syncRepo, type Repo } from '../src/sync/repo.js';
import { executorHarness, type ExecutorHarness } from './executor.js';
import { actorFor, captureLogs, headerActor, testConfig } from './helpers.js';

type Row = Extract<BootstrapFrame, { t: 'row' }>;

let h: ExecutorHarness;
let app: FastifyInstance;
const registry = syncRegistry({ includeFixtures: false });

const ana = randomUUID(); // member of ENG; owns the personal view
const sam = randomUUID(); // member of private SEC
const root = randomUUID(); // Admin, member of nothing, owns nothing
const ids = {
  workspace: randomUUID(),
  eng: randomUUID(),
  sec: randomUUID(),
  personal: randomUUID(),
  secPersonal: randomUUID(),
  engDefault: randomUUID(),
  secDefault: randomUUID(),
};

const view = (
  id: string,
  name: string,
  extra: { scope: 'workspace' | 'team' | 'personal'; teamId: string | null },
) => ({
  id,
  name,
  model: 'issue' as const,
  description: '',
  icon: null,
  color: null,
  ownerId: ana,
  creatorId: ana,
  filters: { and: [] },
  display: DEFAULT_VIEW_STATE,
  syncGroups: [],
  ...extra,
});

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

beforeAll(async () => {
  h = await executorHarness();
  await transaction(async (repo) => {
    for (const [id, name] of [
      [ana, 'ana'],
      [sam, 'sam'],
      [root, 'root'],
    ] as const) {
      await repo.insert('User', { id, email: `${name}@example.com`, name, displayName: name });
    }
    await repo.insert('TeamMembership', { id: randomUUID(), teamId: h.teams.eng, userId: ana });
    await repo.insert('TeamMembership', { id: randomUUID(), teamId: h.teams.sec, userId: sam });
    await repo.insert(
      'CustomView',
      view(ids.workspace, 'Everyone', { scope: 'workspace', teamId: null }),
    );
    await repo.insert(
      'CustomView',
      view(ids.eng, 'ENG board', { scope: 'team', teamId: h.teams.eng }),
    );
    await repo.insert(
      'CustomView',
      view(ids.sec, 'SEC board', { scope: 'team', teamId: h.teams.sec }),
    );
    await repo.insert(
      'CustomView',
      view(ids.personal, 'Mine', { scope: 'personal', teamId: null }),
    );
    for (const [id, teamId, tab] of [
      [ids.engDefault, h.teams.eng, 'all'],
      [ids.secDefault, h.teams.sec, 'all'],
    ] as const) {
      await repo.insert('ViewDefault', {
        id,
        teamId,
        tab,
        display: DEFAULT_VIEW_STATE,
        updatedById: ana,
        syncGroups: [],
      });
    }
  });

  const config = testConfig();
  const lifecycle = new Lifecycle();
  const eng = { teamId: h.teams.eng, private: false };
  app = await buildApp({
    config,
    lifecycle,
    logger: createLogger(config, captureLogs().stream),
    sync: {
      pool: h.pool,
      registry,
      resolveActor: headerActor({
        ana: actorFor({ id: ana, memberships: [eng] }),
        sam: actorFor({ id: sam, memberships: [{ teamId: h.teams.sec, private: true }] }),
        root: actorFor({ id: root, role: 'admin' }),
      }),
    },
  });
  lifecycle.markReady();
});
afterAll(async () => {
  await app.close();
  await h.close();
});

const userOf = (actor: string) => ({ ana, sam, root })[actor as 'ana'];

async function bootstrapRows(actor: string): Promise<Row[]> {
  const res = await app.inject({
    url: `/sync/bootstrap?userId=${userOf(actor)}`,
    headers: { 'x-test-actor': actor },
  });
  expect(res.statusCode).toBe(200);
  const decoder = new NdjsonDecoder();
  return [...decoder.push(new Uint8Array(res.rawPayload)), ...decoder.end()]
    .map(decodeBootstrapFrame)
    .filter((f): f is Row => f.t === 'row');
}

const idsOf = (rows: readonly Row[], model: string) =>
  rows
    .filter((r) => r.m === model)
    .map((r) => r.d.id)
    .sort();

async function loggedGroups(model: string, id: string): Promise<string[]> {
  const { rows } = await h.pool.query<{ groups: string[] }>(
    'SELECT groups FROM sync_log WHERE model = $1 AND model_id = $2 ORDER BY sync_id',
    [model, id],
  );
  return rows.flatMap((r) => r.groups);
}

describe('the groups the repo logs for a view', () => {
  it('are the workspace for workspace and public-team views, the private team for its views', async () => {
    expect(await loggedGroups('CustomView', ids.workspace)).toEqual(['workspace']);
    expect(await loggedGroups('CustomView', ids.eng)).toEqual(['workspace']);
    expect(await loggedGroups('CustomView', ids.sec)).toEqual([`team:${h.teams.sec}`]);
  });

  it('are the owner’s user group alone for a personal view', async () => {
    expect(await loggedGroups('CustomView', ids.personal)).toEqual([`user:${ana}`]);
  });

  it('give a team default its team’s groups', async () => {
    expect(await loggedGroups('ViewDefault', ids.engDefault)).toEqual(['workspace']);
    expect(await loggedGroups('ViewDefault', ids.secDefault)).toEqual([`team:${h.teams.sec}`]);
  });
});

describe('bootstrap', () => {
  it('gives the owner every view she may see, her personal view included', async () => {
    const rows = await bootstrapRows('ana');
    expect(idsOf(rows, 'CustomView')).toEqual([ids.workspace, ids.eng, ids.personal].sort());
    expect(idsOf(rows, 'ViewDefault')).toEqual([ids.engDefault]);
  });

  it('gives an Admin who owns nothing no personal view, and no private team’s view', async () => {
    const rows = await bootstrapRows('root');
    expect(idsOf(rows, 'CustomView')).toEqual([ids.workspace, ids.eng].sort());
    expect(JSON.stringify(rows)).not.toContain(ids.personal);
    expect(JSON.stringify(rows)).not.toContain(h.teams.sec);
  });

  it('gives a private team’s member its views and defaults, and no one else’s personal view', async () => {
    const rows = await bootstrapRows('sam');
    expect(idsOf(rows, 'CustomView')).toEqual([ids.workspace, ids.eng, ids.sec].sort());
    expect(idsOf(rows, 'ViewDefault')).toEqual([ids.engDefault, ids.secDefault].sort());
    expect(JSON.stringify(rows)).not.toContain(ids.personal);
  });

  it('carries the groups a client needs and matches the client models', async () => {
    for (const row of await bootstrapRows('ana')) {
      if (row.m !== 'CustomView' && row.m !== 'ViewDefault') continue;
      const model = registry.models.find((m) => m.name === row.m);
      expect(model?.def.rowSchema.parse(row.d)).toEqual(row.d);
      expect(row.d['groups']).toEqual(await loggedGroups(row.m, String(row.d.id)));
    }
  });
});

describe('a view whose scope changes', () => {
  it('is regrouped: a personal view made a workspace view reaches everyone, and logs the new groups', async () => {
    const id = randomUUID();
    await transaction((repo) =>
      repo.insert('CustomView', view(id, 'Soon shared', { scope: 'personal', teamId: null })),
    );
    expect(idsOf(await bootstrapRows('root'), 'CustomView')).not.toContain(id);
    await transaction((repo) => repo.update('CustomView', id, { scope: 'workspace' }));
    expect(idsOf(await bootstrapRows('root'), 'CustomView')).toContain(id);
    expect((await loggedGroups('CustomView', id)).slice(-1)).toEqual(['workspace']);
  });
});
