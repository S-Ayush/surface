// PLAN-042 leak test (SPEC-042 AC-9; permissions.md §5; CLAUDE.md rule 4). Private team SEC has
// triage on. For a Member and an Admin outside it, every triage operation, `issue.create` and the
// list operations asking for Triage answer exactly as for a team or issue that never existed, and
// write nothing. A SEC member gets the data, so the answers come from visibility.
//
// Last run 2026-12-30 on a throwaway database, with migration 0032.
import { randomUUID } from 'node:crypto';
import type { Actor } from '@surface/domain';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '../src/db/uuidv7.js';
import type { Executor } from '../src/executor/execute.js';
import { syncRepo, type Repo } from '../src/sync/repo.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor } from './helpers.js';

let h: ExecutorHarness;
let executor: Executor;
let outsiders: Actor[];
let sam: Actor;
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

/** What the caller learns: the result, or the error without its correlation id. */
async function answer(operation: string, input: object, actor: Actor): Promise<unknown> {
  const result = await executor.execute(operation, input, actor);
  return result.ok ? result.result : { code: result.error.code, message: result.error.message };
}

const syncLogSize = async () =>
  (await h.pool.query<{ n: string }>('SELECT count(*) AS n FROM sync_log')).rows[0]?.n;

beforeAll(async () => {
  h = await executorHarness();
  ({ executor } = testExecutor(h.pool));
  const ids = { ana: randomUUID(), zoe: randomUUID(), sam: randomUUID() };
  await transaction(async (repo) => {
    for (const [name, id] of Object.entries(ids)) {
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
      [h.teams.eng, ids.ana],
      [h.teams.eng, ids.zoe],
      [h.teams.sec, ids.sam],
    ] as const) {
      await repo.insert('TeamMembership', { id: uuidv7(), teamId, userId, syncGroups: [] });
    }
  });
  const inEng = [{ teamId: h.teams.eng, private: false }];
  const publicTeams = [h.teams.eng];
  outsiders = [
    actorFor({ id: ids.ana, memberships: inEng, publicTeams }),
    actorFor({ id: ids.zoe, role: 'admin', memberships: inEng, publicTeams }),
  ];
  sam = actorFor({
    id: ids.sam,
    memberships: [{ teamId: h.teams.sec, private: true }],
    publicTeams,
  });
  await answer('team.updateTriage', { team: 'SEC', enabled: true, responsible: [ids.sam] }, sam);
  const status = await h.pool.query<{ id: string }>(
    "SELECT id FROM workflow_statuses WHERE team_id = $1 AND category = 'triage'",
    [h.teams.sec],
  );
  const created = (await answer(
    'issue.create',
    { team: 'SEC', title: 'secret', status: status.rows[0]?.id },
    sam,
  )) as { id: string };
  secIssue = created.id;
});

afterAll(async () => {
  await h.close();
});

describe('private-team triage leaks (SPEC-042 AC-9)', () => {
  it.each([
    ['triage.list', {}],
    ['team.updateTriage', { enabled: false }],
    ['issue.create', { title: 'x' }],
    ['issue.list', { filter: { field: 'status.category', op: 'eq', value: 'triage' } }],
    ['issue.count', { includeTriage: true }],
    ['issue.groupBy', { by: 'status', includeTriage: true }],
  ])('%s answers for SEC as for an unknown team', async (operation, input) => {
    const before = await syncLogSize();
    for (const actor of outsiders) {
      // The message repeats the key the caller typed, and nothing else differs.
      const hidden = JSON.stringify(await answer(operation, { ...input, team: 'SEC' }, actor));
      const missing = JSON.stringify(await answer(operation, { ...input, team: 'ZZZ' }, actor));
      expect(hidden).toContain('NOT_FOUND');
      expect(hidden.replaceAll('SEC', '?')).toBe(missing.replaceAll('ZZZ', '?'));
    }
    expect(await syncLogSize()).toBe(before);
  });

  it.each([
    ['triage.accept', {}],
    ['triage.decline', { comment: 'no' }],
    ['triage.snooze', { until: '2099-01-01T00:00:00.000Z' }],
  ])('%s answers for a SEC issue as for a missing one', async (operation, input) => {
    const before = await syncLogSize();
    for (const actor of outsiders) {
      for (const [hidden, missing] of [
        [secIssue, uuidv7()],
        ['SEC-1', 'SEC-999'],
      ]) {
        const forHidden = JSON.stringify(
          await answer(operation, { ...input, issue: hidden }, actor),
        );
        const forMissing = JSON.stringify(
          await answer(operation, { ...input, issue: missing }, actor),
        );
        expect(forHidden.replaceAll(String(hidden), '?')).toBe(
          forMissing.replaceAll(String(missing), '?'),
        );
      }
    }
    expect(await syncLogSize()).toBe(before);
  });

  it('lists and counts across teams never include the SEC triage issue', async () => {
    const asking = { includeTriage: true };
    for (const actor of outsiders) {
      expect(JSON.stringify(await answer('issue.list', asking, actor))).not.toContain(secIssue);
      expect(await answer('issue.count', asking, actor)).toEqual({ count: 0 });
    }
    expect(await answer('issue.count', asking, sam)).toEqual({ count: 1 });
  });
});
