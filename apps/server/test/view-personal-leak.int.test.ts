// PLAN-021 S7a leak test (SPEC-021 AC-32, E21, E37-E40, D22; permissions.md §5): a personal view is
// never seen, taken over or shared by anyone but its owner, an Admin included, and the sync log
// sends `D` and `U` only to the right groups. Real executor and repo on Postgres.
//
// NOT RUN (testing pause). Changes each test catches:
// - "nobody else sees it": drop `viewVisibleSql`'s personal branch (get/update answer for Admin or
//   another member) or the repo's `user:<owner>` group for a personal view;
// - "Admin can't take it over": let `view.update` skip the owner-only rule for an Admin on a
//   personal view (E38/AC-32: `owner` is INVALID_INPUT);
// - "making it personal": drop the owner-or-Admin check (E39), or give the view to the wrong user
//   (E40: owner must be the Admin, not the old owner);
// - "sync D/U": record the `U` under the old groups, or skip the `D` (everyone else would keep a
//   view that is now someone's personal one).
import { randomUUID } from 'node:crypto';
import type { Actor } from '@surface/domain';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '../src/db/uuidv7.js';
import { syncRepo } from '../src/sync/repo.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor } from './helpers.js';

let h: ExecutorHarness;
let run: (name: string, input: unknown, actor: Actor) => Promise<Record<string, unknown>>;
const ada = randomUUID();
const bob = randomUUID();
const root = randomUUID(); // Admin
const gone = randomUUID(); // deactivated later

beforeAll(async () => {
  h = await executorHarness();
  const client = await h.pool.connect();
  try {
    await client.query('BEGIN');
    const repo = syncRepo(drizzle({ client, casing: 'snake_case' }), new Date());
    for (const [id, name] of [
      [ada, 'ada'],
      [bob, 'bob'],
      [root, 'root'],
      [gone, 'gone'],
    ] as const) {
      await repo.insert('User', { id, email: `${name}@example.com`, name, displayName: name });
    }
    for (const user of [ada, bob, root]) {
      await repo.insert('TeamMembership', { id: randomUUID(), teamId: h.teams.eng, userId: user });
    }
    await repo.flush({});
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  const { executor } = testExecutor(h.pool);
  run = async (name, input, actor) =>
    JSON.parse(JSON.stringify(await executor.execute(name, input, actor))) as Record<
      string,
      unknown
    >;
});
afterAll(async () => {
  await h.close();
});

const as = (id: string, role: 'member' | 'admin' = 'member'): Actor =>
  actorFor({
    id,
    role,
    memberships: [{ teamId: h.teams.eng, private: false }],
    publicTeams: [h.teams.eng],
  });
const adaActor = () => as(ada);
const bobActor = () => as(bob);
const rootActor = () => as(root, 'admin');
const fullKey = () =>
  actorFor(
    { id: ada, memberships: [{ teamId: h.teams.eng, private: false }], publicTeams: [h.teams.eng] },
    { kind: 'api', apiKey: { id: 'k', permissions: null, teamIds: null, allowDestructive: false } },
  );

const filters = { field: 'priority', op: 'eq', value: 1 };
const log = async (id: string) =>
  (
    await h.pool.query<{ action: string; groups: string[] }>(
      `SELECT action, groups FROM sync_log WHERE model = 'CustomView' AND model_id = $1 ORDER BY sync_id`,
      [id],
    )
  ).rows;

async function personal(owner: Actor = adaActor()): Promise<string> {
  const id = uuidv7();
  const made = await run('view.create', { id, name: 'Mine', scope: 'personal', filters }, owner);
  expect(made['ok']).toBe(true);
  return id;
}
async function shared(owner: Actor = adaActor()): Promise<string> {
  const id = uuidv7();
  const made = await run('view.create', { id, name: 'Shared', scope: 'workspace', filters }, owner);
  expect(made['ok']).toBe(true);
  return id;
}
const sameAsUnknown = async (viewId: string, actor: Actor, input: Record<string, unknown>) => {
  const unknown = randomUUID();
  const a = await run('view.update', { view: viewId, ...input }, actor);
  const b = await run('view.update', { view: unknown, ...input }, actor);
  const strip = (x: Record<string, unknown>, id: string) =>
    JSON.stringify(x, (k, v: unknown) => (k === 'correlationId' ? undefined : v))
      .split(id)
      .join('<id>');
  expect(a['ok']).toBe(false);
  expect(strip(a, viewId)).toBe(strip(b, unknown));
};

describe('a personal view is its owner’s alone (AC-32, D22)', () => {
  it('is stored under user:<owner> and nobody else’s group', async () => {
    const id = await personal();
    expect(await log(id)).toEqual([{ action: 'I', groups: [`user:${ada}`] }]);
  });

  it('answers view.get and view.update like an unknown view for another member, an Admin and a key of another user', async () => {
    const id = await personal();
    for (const actor of [bobActor(), rootActor()]) {
      const got = await run('view.get', { view: id }, actor);
      expect(got['ok']).toBe(false);
      await sameAsUnknown(id, actor, { name: 'taken' });
    }
    const owner = await run('view.get', { view: id }, fullKey());
    expect(owner['ok']).toBe(true);
  });

  it('refuses owner on a personal view with INVALID_INPUT and logs nothing (E38)', async () => {
    const id = await personal();
    const before = await log(id);
    const answer = await run('view.update', { view: id, owner: bob }, adaActor());
    expect(JSON.stringify(answer)).toContain('INVALID_INPUT');
    expect(await log(id)).toEqual(before);
  });

  it('does not let an Admin take a personal view over by setting the owner', async () => {
    const id = await personal();
    const answer = await run('view.update', { view: id, owner: root }, rootActor());
    expect(answer['ok']).toBe(false);
    expect(await log(id)).toEqual([{ action: 'I', groups: [`user:${ada}`] }]);
  });

  it('does not let a non-owner share or move it, whatever they name', async () => {
    const id = await personal();
    for (const actor of [bobActor(), rootActor()]) {
      await sameAsUnknown(id, actor, { scope: 'workspace' });
      await sameAsUnknown(id, actor, { scope: { team: 'ENG' } });
    }
    expect(await log(id)).toEqual([{ action: 'I', groups: [`user:${ada}`] }]);
  });

  it('gives a view made personal by its owner: D for the old groups, U for user:<owner> only (E39 owner case)', async () => {
    const id = await shared();
    const moved = await run('view.update', { view: id, scope: 'personal' }, adaActor());
    expect(moved['ok']).toBe(true);
    expect(await log(id)).toEqual([
      { action: 'I', groups: ['workspace'] },
      { action: 'D', groups: ['workspace'] },
      { action: 'U', groups: [`user:${ada}`] },
    ]);
  });

  it('refuses a member who is not the owner making it personal, and leaves it shared (E39)', async () => {
    const id = await shared();
    const answer = await run('view.update', { view: id, scope: 'personal' }, bobActor());
    expect(JSON.stringify(answer)).toContain('FORBIDDEN');
    expect(await log(id)).toEqual([{ action: 'I', groups: ['workspace'] }]);
  });

  it('makes it the Admin’s own when an Admin does it: owner is the Admin, never Ada or Bob (E40)', async () => {
    const id = await shared();
    const moved = await run('view.update', { view: id, scope: 'personal' }, rootActor());
    expect(moved['ok']).toBe(true);
    expect(await log(id)).toEqual([
      { action: 'I', groups: ['workspace'] },
      { action: 'D', groups: ['workspace'] },
      { action: 'U', groups: [`user:${root}`] },
    ]);
    const { rows } = await h.pool.query<{ owner_id: string; creator_id: string }>(
      'SELECT owner_id, creator_id FROM custom_views WHERE id = $1',
      [id],
    );
    expect(rows).toEqual([{ owner_id: root, creator_id: ada }]);
    // Ada, who wrote it, no longer sees it.
    expect((await run('view.get', { view: id }, adaActor()))['ok']).toBe(false);
  });

  it('never puts a personal row into another user’s group however its owner edits it', async () => {
    const id = await personal();
    await run('view.update', { view: id, name: 'Renamed' }, adaActor());
    await run(
      'view.update',
      { view: id, filters: { field: 'priority', op: 'eq', value: 2 } },
      adaActor(),
    );
    const rows = await log(id);
    expect(rows.length).toBeGreaterThan(1);
    for (const row of rows) expect(row.groups).toEqual([`user:${ada}`]);
  });
});

describe('a shared view whose owner is deactivated, and the same owner sent again (E21)', () => {
  it('lets an Admin pick a new owner, and keeps the view in its groups', async () => {
    const id = await shared();
    await h.pool.query(`UPDATE users SET active = false WHERE id = $1`, [ada]);
    try {
      const answer = await run('view.update', { view: id, owner: bob }, rootActor());
      expect(answer['ok']).toBe(true);
      const rows = await log(id);
      expect(rows.at(-1)).toEqual({ action: 'U', groups: ['workspace'] });
    } finally {
      await h.pool.query(`UPDATE users SET active = true WHERE id = $1`, [ada]);
    }
  });
});

describe('a view in a private team after its owner leaves (E37)', () => {
  it('stays in team:<id>, so the former owner no longer sees it', async () => {
    const sam = randomUUID();
    const samActor = actorFor({
      id: sam,
      role: 'member',
      memberships: [{ teamId: h.teams.sec, private: true }],
      publicTeams: [],
    });
    const client = await h.pool.connect();
    try {
      await client.query('BEGIN');
      const repo = syncRepo(drizzle({ client, casing: 'snake_case' }), new Date());
      await repo.insert('User', {
        id: sam,
        email: 'sam@example.com',
        name: 'sam',
        displayName: 'sam',
      });
      await repo.insert('TeamMembership', { id: randomUUID(), teamId: h.teams.sec, userId: sam });
      await repo.flush({});
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    const id = uuidv7();
    await run('view.create', { id, name: 'Sec view', scope: { team: 'SEC' }, filters }, samActor);
    await h.pool.query('DELETE FROM team_memberships WHERE team_id = $1 AND user_id = $2', [
      h.teams.sec,
      sam,
    ]);
    // Sam still holds the stale actor: the fresh read after the lock refuses, like an unknown view.
    const answer = await run('view.update', { view: id, name: 'Still mine' }, samActor);
    expect(answer['ok']).toBe(false);
    expect(await log(id)).toEqual([{ action: 'I', groups: [`team:${h.teams.sec}`] }]);
  });
});
