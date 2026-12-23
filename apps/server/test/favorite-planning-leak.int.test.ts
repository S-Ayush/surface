// M3 leak test (SPEC-034 §4 and E-3; permissions.md §5; CLAUDE.md rule 4; private-team leak tests
// are not held, plans README §6). Private team SEC, with Sam in it; Ana is a Member of public ENG
// only. A project or a cycle of SEC can be starred by Sam and by nobody outside the team, and a
// favorite whose target the owner can no longer see is left out of their list.
import { randomUUID } from 'node:crypto';
import { systemActor, type Actor } from '@surface/domain';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '../src/db/uuidv7.js';
import type { Executor } from '../src/executor/execute.js';
import { syncRepo } from '../src/sync/repo.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor } from './helpers.js';

let h: ExecutorHarness;
let executor: Executor;
let ana: Actor;
let sam: Actor;
let samWithoutSec: Actor;
const anaId = randomUUID();
const samId = randomUUID();
const project = uuidv7();
let cycleId = '';

async function ok(operation: string, input: object, actor: Actor): Promise<unknown> {
  const result = await executor.execute(operation, input, actor);
  if (!result.ok) throw new Error(`${operation}: ${result.error.code} ${result.error.message}`);
  return result.result;
}

async function code(operation: string, input: object, actor: Actor): Promise<string> {
  const result = await executor.execute(operation, input, actor);
  return result.ok ? 'ok' : result.error.code;
}

/** What `favorite.list` shows the actor, as one string. */
async function listed(actor: Actor): Promise<string> {
  return JSON.stringify(await ok('favorite.list', {}, actor));
}

/** Everything Ana's sync groups have ever been sent, as one string. */
async function seenByAna(): Promise<string> {
  const { rows } = await h.pool.query<{ t: string }>(
    'SELECT row_to_json(s)::text AS t FROM sync_log s WHERE s.groups && $1::text[]',
    [['workspace', `team:${h.teams.eng}`, `user:${anaId}`]],
  );
  return rows.map((row) => row.t).join('\n');
}

beforeAll(async () => {
  h = await executorHarness();
  const client = await h.pool.connect();
  try {
    await client.query('BEGIN');
    const repo = syncRepo(drizzle({ client, casing: 'snake_case' }), new Date());
    for (const [id, name] of [
      [anaId, 'ana'],
      [samId, 'sam'],
    ] as const) {
      await repo.insert('User', {
        id,
        email: `${name}@example.com`,
        name,
        displayName: name,
        role: 'member',
        syncGroups: [],
      });
    }
    for (const [teamId, userId] of [
      [h.teams.eng, anaId],
      [h.teams.eng, samId],
      [h.teams.sec, samId],
    ] as const) {
      await repo.insert('TeamMembership', { id: randomUUID(), teamId, userId, syncGroups: [] });
    }
    await repo.flush({});
    await client.query('COMMIT');
  } finally {
    client.release();
  }
  const publicTeams = [h.teams.eng];
  ana = actorFor({
    id: anaId,
    memberships: [{ teamId: h.teams.eng, private: false }],
    publicTeams,
  });
  sam = actorFor({
    id: samId,
    memberships: [
      { teamId: h.teams.eng, private: false },
      { teamId: h.teams.sec, private: true },
    ],
    publicTeams,
  });
  samWithoutSec = actorFor({
    id: samId,
    memberships: [{ teamId: h.teams.eng, private: false }],
    publicTeams,
  });
  executor = testExecutor(h.pool).executor;
  await ok('project.create', { id: project, team: 'SEC', name: 'Operation nightjar' }, sam);
  await ok('team.updateCycleSettings', { team: 'SEC', enabled: true }, sam);
  await ok('cycle.tick', { team: 'SEC' }, systemActor());
  const { rows } = await h.pool.query<{ id: string }>(
    'SELECT id FROM cycles WHERE team_id = $1 ORDER BY number LIMIT 1',
    [h.teams.sec],
  );
  cycleId = rows[0]?.id ?? '';
}, 120_000);

afterAll(async () => {
  await h?.close();
});

describe('starring a private team’s project and cycle (SPEC-034 §4)', () => {
  it('a member can star both', async () => {
    await ok('favorite.add', { id: uuidv7(), target: { project } }, sam);
    await ok('favorite.add', { id: uuidv7(), target: { team: 'SEC', cycle: cycleId } }, sam);
    const mine = await listed(sam);
    expect(mine).toContain('Operation nightjar');
    expect(mine).toContain(cycleId);
  });

  it('an outsider cannot name either one: NOT_FOUND, never FORBIDDEN', async () => {
    expect(await code('favorite.add', { id: uuidv7(), target: { project } }, ana)).toBe(
      'NOT_FOUND',
    );
    expect(
      await code('favorite.add', { id: uuidv7(), target: { team: 'SEC', cycle: cycleId } }, ana),
    ).toBe('NOT_FOUND');
    expect(
      await code('favorite.add', { id: uuidv7(), target: { team: 'SEC', cycle: 'current' } }, ana),
    ).toBe('NOT_FOUND');
  });

  it('nothing about the private project or cycle reaches the outsider’s sync groups', async () => {
    const seen = await seenByAna();
    expect(seen).not.toContain(project);
    expect(seen).not.toContain('nightjar');
    expect(seen).not.toContain(cycleId);
  });

  it('a favorite whose target the owner can no longer see is left out of the list', async () => {
    const after = await listed(samWithoutSec);
    expect(after).not.toContain('nightjar');
    expect(after).not.toContain(cycleId);
  });
});

describe('what happens to a favorite when its target goes (SPEC-034 E-3)', () => {
  it('purging the project deletes its favorites with a logged delete in the owner’s group only', async () => {
    await ok('project.delete', { project }, sam);
    await h.pool.query(
      "UPDATE projects SET deleted_at = now() - interval '31 days' WHERE id = $1",
      [project],
    );
    expect(await ok('project.expire', { project }, systemActor())).toEqual({ outcome: 'purged' });
    const { rows: left } = await h.pool.query('SELECT 1 FROM favorites WHERE project_id = $1', [
      project,
    ]);
    expect(left).toEqual([]);
    const { rows: logged } = await h.pool.query<{ groups: string[] }>(
      "SELECT groups FROM sync_log s WHERE row_to_json(s)::text LIKE '%Favorite%' AND row_to_json(s)::text LIKE $1",
      [`%${project}%`],
    );
    expect(logged.length).toBeGreaterThan(0);
    for (const row of logged) expect(row.groups).toEqual([`user:${samId}`]);
    expect(await seenByAna()).not.toContain(project);
  });

  it('turning cycles off removes the favorites of cycles that have not started', async () => {
    const { rows } = await h.pool.query<{ id: string }>(
      "SELECT id FROM cycles WHERE team_id = $1 AND starts_at > now() ORDER BY number LIMIT 1",
      [h.teams.sec],
    );
    const upcoming = rows[0]?.id;
    expect(upcoming, 'the tick creates upcoming cycles').toBeDefined();
    await ok('favorite.add', { id: uuidv7(), target: { team: 'SEC', cycle: upcoming } }, sam);
    await ok('team.updateCycleSettings', { team: 'SEC', enabled: false }, sam);
    const { rows: left } = await h.pool.query('SELECT 1 FROM favorites WHERE cycle_id = $1', [
      upcoming,
    ]);
    expect(left).toEqual([]);
  });
});
