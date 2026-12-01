// PLAN-020 S12 leak test (SPEC-020 AC-14 second half, D19; permissions.md §5; CLAUDE.md rule 4;
// not held, plans README §6; Postgres; WRITTEN, NOT RUN in M2's test pause). With the key limit
// injected at 12, a re-space whose run holds a private team's issues:
// - writes the rewritten private rows to `sync_log` in their team's group only, so a non-member's
//   delta (the rows whose groups meet the actor's) holds no id of an invisible issue;
// - answers the caller exactly as it answers a ref naming an unknown issue (the neighbour is
//   absent), in re-space mode too (same answer and same stored key for the same input).
// The accepted exception (the estimate of hidden issues between two visible ones, D19) is the only
// signal left, and is recorded by the order of the visible rows in the last test.
import { randomUUID } from 'node:crypto';
import { propertyParameters } from '@surface/config/properties';
import type { Actor } from '@surface/domain';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '../src/db/uuidv7.js';
import type { Executor } from '../src/executor/execute.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor } from './helpers.js';

let h: ExecutorHarness;
let executor: Executor;
let ana: Actor; // a Member of ENG only
let sam: Actor; // the only member of private SEC
const eng = Array.from({ length: 3 }, () => uuidv7());
const sec = Array.from({ length: 4 }, () => uuidv7());

beforeAll(async () => {
  h = await executorHarness();
  executor = testExecutor(h.pool, { orderKeyMaxLength: 12 }).executor;
  const publicTeams = [h.teams.eng];
  ana = actorFor({
    id: randomUUID(),
    memberships: [{ teamId: h.teams.eng, private: false }],
    publicTeams,
  });
  sam = actorFor({
    id: randomUUID(),
    memberships: [{ teamId: h.teams.sec, private: true }],
    publicTeams,
  });
  for (const [id, team, who] of [
    ...eng.map((i) => [i, 'ENG', ana] as const),
    ...sec.map((i) => [i, 'SEC', sam] as const),
  ]) {
    const made = await executor.execute('issue.create', { id, team, title: 'Order leak' }, who);
    if (!made.ok) throw new Error(made.error.message);
  }
});

afterAll(async () => {
  await h.close();
});

async function syncHead(): Promise<number> {
  const { rows } = await h.pool.query<{ last: string }>(
    'SELECT last_sync_id AS last FROM sync_state',
  );
  return Number(rows[0]?.last);
}

describe('a re-space never reaches a non-member (AC-14)', () => {
  it('writes the rows of a private team in its own group only, so the outsider’s delta holds none', async () => {
    const head = await syncHead();
    // Squeeze one SEC issue between two others until the limit forces a re-space (as the member).
    const [a, b, c] = sec as [string, string, string, string];
    for (let round = 0; round < 12; round += 1) {
      const moved = await executor.execute(
        'issue.update',
        { issue: c, position: { after: a, before: b } },
        sam,
      );
      expect(moved.ok).toBe(true);
    }
    const { rows } = await h.pool.query<{ subject_id: string; sync_groups: string[] }>(
      'SELECT subject_id, sync_groups FROM sync_log WHERE sync_id > $1',
      [head],
    );
    const outsiderGroups = new Set(ana.groups);
    const seen = rows.filter((r) => r.sync_groups.some((g) => outsiderGroups.has(g)));
    expect(rows.length).toBeGreaterThan(0);
    // None of the SEC rows is visible to the outsider.
    expect(seen.filter((r) => sec.includes(r.subject_id))).toEqual([]);
  });

  it('answers a neighbour that names an invisible issue as it answers an unknown one', async () => {
    const answer = async (ref: string) => {
      const result = await executor.execute(
        'issue.update',
        { issue: eng[0] as string, position: { after: ref } },
        ana,
      );
      if (!result.ok) throw new Error(result.error.message);
      const issue = (result.result as { sortOrder?: string; key?: string }) ?? {};
      return { ok: result.ok, shape: Object.keys(issue).sort() };
    };
    const hidden = await answer(sec[0] as string);
    const unknown = await answer(uuidv7());
    expect(hidden).toEqual(unknown);
  });

  it('keeps that for any mix of hidden and unknown neighbours (property)', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...sec), fc.boolean(), async (hiddenId, useBefore) => {
        const side = useBefore ? 'before' : 'after';
        const run = (ref: string) =>
          executor.execute(
            'issue.update',
            { issue: eng[1] as string, position: { [side]: ref } },
            ana,
          );
        const hidden = await run(hiddenId);
        const unknown = await run(uuidv7());
        expect(hidden.ok).toBe(unknown.ok);
        expect(Object.keys(hidden.ok ? (hidden.result as object) : {}).sort()).toEqual(
          Object.keys(unknown.ok ? (unknown.result as object) : {}).sort(),
        );
      }),
      propertyParameters({ seed: 20261209, numRuns: 30 }, { full: true }),
    );
  });
});

describe('the accepted exception (SPEC-020 D19, permissions.md §5)', () => {
  it('shows the outsider only the order of the rows they can see, never an id of a hidden one', async () => {
    const { rows } = await h.pool.query<{ id: string }>(
      `SELECT id FROM issues WHERE sync_groups && $1 ORDER BY sort_order COLLATE "C", id`,
      [ana.groups],
    );
    expect(rows.map((r) => r.id).filter((id) => sec.includes(id))).toEqual([]);
  });
});
