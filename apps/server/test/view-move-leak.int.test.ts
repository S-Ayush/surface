// PLAN-021 S7a leak test (SPEC-021 §4.1, §5.1; permissions.md §5 "Views and defaults"; SPEC-011
// §4.8): what the sync log records when a view is created, edited and moved, through the real
// executor and repo on Postgres. A view that leaves a group is deleted for that group first (`D`
// with the OLD groups) and then written for the new ones (`U`), so nobody keeps a view they may no
// longer see, and nobody outside the new groups receives its row.
//
// NOT RUN (M2 testing hold). Real changes that make it fail: in `repo.update`'s change path, skip
// the `D` for the old groups (the "no longer visible" case fails); in update.ts, write `scope`
// without `teamId` (the CHECK or the group assertion fails); in create.ts, insert with
// `scope: 'workspace'` whatever the input (the team-group case fails).
import { randomUUID } from 'node:crypto';
import { DEFAULT_VIEW_STATE, type Actor } from '@surface/domain';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '../src/db/uuidv7.js';
import { syncRepo } from '../src/sync/repo.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor } from './helpers.js';

let h: ExecutorHarness;
let run: (name: string, input: unknown, actor: Actor) => Promise<Record<string, unknown>>;
const sam = randomUUID(); // member of SEC (private) and ENG (public)
const ana = randomUUID(); // member of ENG only

beforeAll(async () => {
  h = await executorHarness();
  const client = await h.pool.connect();
  try {
    await client.query('BEGIN');
    const repo = syncRepo(drizzle({ client, casing: 'snake_case' }), new Date());
    for (const [id, name] of [
      [sam, 'sam'],
      [ana, 'ana'],
    ] as const) {
      await repo.insert('User', { id, email: `${name}@example.com`, name, displayName: name });
    }
    await repo.insert('TeamMembership', { id: randomUUID(), teamId: h.teams.sec, userId: sam });
    await repo.insert('TeamMembership', { id: randomUUID(), teamId: h.teams.eng, userId: sam });
    await repo.insert('TeamMembership', { id: randomUUID(), teamId: h.teams.eng, userId: ana });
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

const samActor = () =>
  actorFor({
    id: sam,
    memberships: [
      { teamId: h.teams.eng, private: false },
      { teamId: h.teams.sec, private: true },
    ],
    publicTeams: [h.teams.eng],
  });
const anaActor = () =>
  actorFor({
    id: ana,
    memberships: [{ teamId: h.teams.eng, private: false }],
    publicTeams: [h.teams.eng],
  });

const log = async (id: string) =>
  (
    await h.pool.query<{ action: string; groups: string[] }>(
      `SELECT action, groups FROM sync_log WHERE model = 'CustomView' AND model_id = $1 ORDER BY sync_id`,
      [id],
    )
  ).rows;

const filters = { field: 'priority', op: 'eq', value: 1 };

describe('the sync log of a view that is created, edited and moved', () => {
  it('records a team view under its team groups: workspace for a public team, team:<id> for a private one', async () => {
    const pub = uuidv7();
    const priv = uuidv7();
    await run('view.create', { id: pub, name: 'Pub', scope: { team: 'ENG' }, filters }, samActor());
    await run(
      'view.create',
      { id: priv, name: 'Priv', scope: { team: 'SEC' }, filters },
      samActor(),
    );
    expect(await log(pub)).toEqual([{ action: 'I', groups: ['workspace'] }]);
    expect(await log(priv)).toEqual([{ action: 'I', groups: [`team:${h.teams.sec}`] }]);
  });

  it('records a personal view under its owner only', async () => {
    const id = uuidv7();
    await run('view.create', { id, name: 'Mine', scope: 'personal', filters }, samActor());
    expect(await log(id)).toEqual([{ action: 'I', groups: [`user:${sam}`] }]);
  });

  it('deletes a view for the old groups before writing it for the new ones when it moves', async () => {
    const id = uuidv7();
    await run('view.create', { id, name: 'Mover', scope: { team: 'ENG' }, filters }, samActor());
    const moved = await run('view.update', { view: id, scope: { team: 'SEC' } }, samActor());
    expect(moved['ok']).toBe(true);
    expect(await log(id)).toEqual([
      { action: 'I', groups: ['workspace'] },
      { action: 'D', groups: ['workspace'] },
      { action: 'U', groups: [`team:${h.teams.sec}`] },
    ]);
    // Ana, who is not in SEC, no longer sees it, and cannot name it.
    const asAna = await run('view.get', { view: id }, anaActor());
    expect(asAna['ok']).toBe(false);
  });

  it('moves a shared view to personal for its owner: D for the old groups, then U for user:<owner>', async () => {
    const id = uuidv7();
    await run('view.create', { id, name: 'Shared', scope: 'workspace', filters }, samActor());
    await run('view.update', { view: id, scope: 'personal' }, samActor());
    expect(await log(id)).toEqual([
      { action: 'I', groups: ['workspace'] },
      { action: 'D', groups: ['workspace'] },
      { action: 'U', groups: [`user:${sam}`] },
    ]);
    expect((await run('view.get', { view: id }, anaActor()))['ok']).toBe(false);
  });

  it('writes one U for an edit that keeps the groups, and nothing for a no-op', async () => {
    const id = uuidv7();
    await run('view.create', { id, name: 'Edit', scope: { team: 'ENG' }, filters }, samActor());
    await run('view.update', { view: id, name: 'Edited' }, samActor());
    await run('view.update', { view: id, name: 'Edited' }, samActor());
    expect(await log(id)).toEqual([
      { action: 'I', groups: ['workspace'] },
      { action: 'U', groups: ['workspace'] },
    ]);
  });

  it('refuses a private team view whose owner is not a member, and writes nothing', async () => {
    const id = uuidv7();
    await run('view.create', { id, name: 'Handover', scope: { team: 'ENG' }, filters }, samActor());
    const before = await log(id);
    const answer = await run(
      'view.update',
      { view: id, scope: { team: 'SEC' }, owner: 'ana@example.com' },
      samActor(),
    );
    expect(answer['ok']).toBe(false);
    expect(await log(id)).toEqual(before);
  });

  it('keeps a view for another user out of a personal view of mine', async () => {
    const id = uuidv7();
    await run(
      'view.create',
      { id, name: 'Hidden', scope: 'personal', filters, display: DEFAULT_VIEW_STATE },
      samActor(),
    );
    const edit = await run('view.update', { view: id, name: 'Taken' }, anaActor());
    expect(edit['ok']).toBe(false);
    const row = await h.pool.query<{ name: string }>(
      'SELECT name FROM custom_views WHERE id = $1',
      [id],
    );
    expect(row.rows[0]?.name).toBe('Hidden');
  });
});
