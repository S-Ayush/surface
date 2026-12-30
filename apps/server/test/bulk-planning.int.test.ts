// Bulk planning fields through the executor (SPEC-030, SPEC-032 §6, SPEC-033 §6): the same rules as
// `issue.update`, per element. Needs Postgres.
import { randomUUID } from 'node:crypto';
import type { Actor } from '@surface/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor } from './helpers.js';

let h: ExecutorHarness;
let actor: Actor;
let executor: ReturnType<typeof testExecutor>['executor'];

async function ok<T = unknown>(operation: string, input: object): Promise<T> {
  const result = await executor.execute(operation, input, actor);
  if (!result.ok) throw new Error(`${operation}: ${result.error.message}`);
  return result.result as T;
}
interface Answer {
  updated: { identifier: string }[];
  skipped: { index: number }[];
}

beforeAll(async () => {
  h = await executorHarness();
  const userId = randomUUID();
  await h.pool.query(
    `INSERT INTO users (id, email, name, display_name, role, sync_groups)
     VALUES ($1, 'ana@example.com', 'Ana', 'ana', 'member', ARRAY['workspace'])`,
    [userId],
  );
  actor = actorFor({
    id: userId,
    memberships: [{ teamId: h.teams.eng, private: false }],
    publicTeams: [h.teams.eng],
  });
  executor = testExecutor(h.pool).executor;
  for (const title of ['one', 'two', 'three']) await ok('issue.create', { team: 'ENG', title });
});
afterAll(async () => {
  await h.close();
});

describe('issue.bulkUpdate planning fields', () => {
  it('never closes a parent loop inside one call', async () => {
    const done = await ok<Answer>('issue.bulkUpdate', {
      updates: [
        { issue: 'ENG-1', parent: 'ENG-2' },
        { issue: 'ENG-2', parent: 'ENG-1' },
      ],
    });
    expect(done.updated.map((u) => u.identifier)).toEqual(['ENG-1']);
    expect(done.skipped.map((s) => s.index)).toEqual([1]);
  });

  it('gives each sub-issue its own place and adds a project’s team once', async () => {
    // Led by another public team, so ENG has to be added.
    const admin = { ...actor, role: 'admin' } as const;
    const made = await executor.execute('team.create', { name: 'Design', key: 'DES' }, admin);
    if (!made.ok) throw new Error(made.error.message);
    const { rows: teams } = await h.pool.query<{ id: string }>(
      "SELECT id FROM teams WHERE key = 'DES'",
    );
    actor = { ...actor, publicTeams: [...actor.publicTeams, teams[0]?.id ?? ''] };
    await ok('project.create', { name: 'Checkout', team: 'DES' });
    const done = await ok<Answer>('issue.bulkUpdate', {
      updates: [
        { issue: 'ENG-2', parent: 'ENG-3', project: 'Checkout' },
        { issue: 'ENG-1', parent: 'ENG-3', project: 'Checkout' },
      ],
    });
    expect(done.skipped).toEqual([]);
    const { rows } = await h.pool.query<{ n: number }>(
      'SELECT count(DISTINCT sub_issue_sort_order)::int AS n FROM issues WHERE parent_id IS NOT NULL',
    );
    expect(rows[0]?.n).toBe(2);
    const joined = await h.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM project_teams pt JOIN teams t ON t.id = pt.team_id
        WHERE t.key = 'ENG'`,
    );
    expect(joined.rows[0]?.n).toBe(1);
  });
});
