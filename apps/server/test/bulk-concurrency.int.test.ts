// PLAN-022 S12 (SPEC-022 AC-14 concurrency half, AC-8 integration half; the user's exception D24;
// Postgres; WRITTEN, NOT RUN in M2's test pause). The real executor and Postgres with the key
// limit injected at 12. Deviation from the plan, which names `sim/test/bulk-real-server.int.test.ts`:
// the deadlock counter `surface_executor_retries_total{cause="deadlock"}` is read from the
// executor's own registry, which `startTestServer` does not expose, so this half sits beside
// `order-respace.int.test.ts` (the plan allows the two files to share one harness). The S1 cycle test
// stays first in the sim file.
import { propertyParameters } from '@surface/config/properties';
import type { Actor } from '@surface/domain';
import fc from 'fast-check';
import { Registry } from 'prom-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '../src/db/uuidv7.js';
import type { Executor } from '../src/executor/execute.js';
import {
  actors as makeActors,
  executorHarness,
  testExecutor,
  type ExecutorHarness,
} from './executor.js';

const LIMIT = 12;
let h: ExecutorHarness;
let executor: Executor;
let metrics: Registry;
let engMember: Actor;

beforeAll(async () => {
  h = await executorHarness();
  metrics = new Registry();
  executor = testExecutor(h.pool, { orderKeyMaxLength: LIMIT, metrics }).executor;
  engMember = makeActors(h.teams).engMember;
});

afterAll(async () => {
  await h.close();
});

async function ok(op: string, input: object): Promise<unknown> {
  const result = await executor.execute(op, input, engMember);
  if (!result.ok) throw new Error(`${op}: ${result.error.message}`);
  return result.result;
}

async function createIssues(count: number): Promise<string[]> {
  const made: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const id = uuidv7();
    await ok('issue.create', { id, team: 'ENG', title: `Bulk ${i}` });
    made.push(id);
  }
  return made;
}

async function deadlocks(): Promise<number> {
  const value = (
    await metrics.getSingleMetric('surface_executor_retries_total')?.get()
  )?.values.find((v) => v.labels['cause'] === 'deadlock');
  return value?.value ?? 0;
}

interface Stored {
  readonly sortOrder: string;
  readonly updatedAt: string;
  readonly history: number;
}

async function stored(id: string): Promise<Stored> {
  const issue = await h.pool.query<{ sort_order: string; updated_at: Date }>(
    'SELECT sort_order, updated_at FROM issues WHERE id = $1',
    [id],
  );
  const history = await h.pool.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM issue_history WHERE issue_id = $1',
    [id],
  );
  return {
    sortOrder: issue.rows[0]?.sort_order ?? '',
    updatedAt: issue.rows[0]?.updated_at.toISOString() ?? '',
    history: history.rows[0]?.n ?? 0,
  };
}

describe('a bulk edit and concurrent edits end in a serial order, with no deadlock (AC-14)', () => {
  it('with and without positions, against moves, label deletes and single edits on overlapping issues', async () => {
    const before = await deadlocks();
    const group = await createIssues(10);
    const labels = ['Alpha', 'Beta', 'Gamma'];
    const labelIds = new Map<string, string>();
    for (const name of labels) {
      const id = uuidv7();
      await ok('label.create', { id, team: 'ENG', name });
      labelIds.set(name, id);
    }
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.oneof(
            fc.record({
              kind: fc.constant('bulk' as const),
              issues: fc.uniqueArray(fc.integer({ min: 0, max: 9 }), {
                minLength: 2,
                maxLength: 6,
              }),
              label: fc.constantFrom(...labels),
              place: fc.boolean(),
              after: fc.integer({ min: 0, max: 9 }),
            }),
            fc.record({
              kind: fc.constant('edit' as const),
              issue: fc.integer({ min: 0, max: 9 }),
              label: fc.constantFrom(...labels),
            }),
            fc.record({
              kind: fc.constant('move' as const),
              issue: fc.integer({ min: 0, max: 9 }),
              after: fc.integer({ min: 0, max: 9 }),
            }),
            fc.record({
              kind: fc.constant('deleteLabel' as const),
              label: fc.constantFrom(...labels),
            }),
          ),
          { minLength: 3, maxLength: 8 },
        ),
        async (steps) => {
          const calls = steps.map((s) => {
            if (s.kind === 'bulk') {
              const anchor = group[s.after] as string;
              const updates = s.issues.map((n, i) => {
                const issue = group[n] as string;
                const previous = i === 0 ? anchor : (group[s.issues[i - 1] as number] as string);
                return {
                  issue,
                  addLabels: [s.label],
                  ...(s.place && previous !== issue ? { position: { after: previous } } : {}),
                };
              });
              return executor.execute('issue.bulkUpdate', { updates }, engMember);
            }
            if (s.kind === 'edit') {
              return executor.execute(
                'issue.update',
                { issue: group[s.issue] as string, addLabels: [s.label] },
                engMember,
              );
            }
            if (s.kind === 'move') {
              const issue = group[s.issue] as string;
              const after = group[s.after] as string;
              if (issue === after) return Promise.resolve({ ok: true as const });
              return executor.execute('issue.update', { issue, position: { after } }, engMember);
            }
            return executor.execute(
              'label.delete',
              { label: labelIds.get(s.label) as string, team: 'ENG' },
              engMember,
            );
          });
          const results = await Promise.all(calls);
          // Never a CONFLICT left over after the executor's retries. A label named after it was
          // deleted is NOT_FOUND for an edit and a skip for a bulk element; neither is a failure here.
          for (const r of results) {
            if ('ok' in r && r.ok) continue;
            expect('error' in r ? r.error.code : 'none').not.toBe('CONFLICT');
          }
          // A total order: distinct (key, id) positions, every key within the limit.
          const { rows } = await h.pool.query<{ n: number; longest: number; distinct: number }>(
            `SELECT count(*)::int AS n, max(length(sort_order))::int AS longest,
                    count(DISTINCT sort_order)::int AS distinct
               FROM issues WHERE id = ANY($1)`,
            [group],
          );
          expect(rows[0]?.n).toBe(group.length);
          expect(rows[0]?.longest).toBeLessThanOrEqual(LIMIT);
          // Labels deleted later are gone from every issue (no half-applied delete).
          const orphans = await h.pool.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM issues i
              WHERE i.id = ANY($1)
                AND EXISTS (SELECT 1 FROM unnest(i.label_ids) x
                             WHERE NOT EXISTS (SELECT 1 FROM labels l WHERE l.id = x))`,
            [group],
          );
          expect(orphans.rows[0]?.n).toBe(0);
        },
      ),
      propertyParameters({ seed: 20261209, numRuns: 20 }, { full: true }),
    );
    // Zero, including a deadlock the retry recovered and one that ended as CONFLICT.
    expect(await deadlocks()).toBe(before);
    expect(before).toBe(0);
  });
});

describe('a skipped element writes nothing, over real Postgres (AC-8, integration half)', () => {
  it('an unknown issue and an element that names itself leave no row, history or key change', async () => {
    const [applied, self, other] = (await createIssues(3)) as [string, string, string];
    const beforeSelf = await stored(self);
    const beforeOther = await stored(other);
    const result = await executor.execute(
      'issue.bulkUpdate',
      {
        updates: [
          { issue: applied, priority: 2 },
          { issue: 'ENG-999999', priority: 2 },
          { issue: self, priority: 2, position: { after: self } },
        ],
      },
      engMember,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const output = result.result as { skipped: { code: string; index: number }[] };
    expect(output.skipped.map((s) => [s.index, s.code])).toEqual([
      [1, 'NOT_FOUND'],
      [2, 'INVALID_INPUT'],
    ]);
    expect(await stored(self)).toEqual(beforeSelf);
    expect(await stored(other)).toEqual(beforeOther);
    const priority = await h.pool.query<{ priority: number }>(
      'SELECT priority FROM issues WHERE id = $1',
      [applied],
    );
    expect(priority.rows[0]?.priority).toBe(2);
  });

  it('a block placement with a skipped middle element follows the skipped element’s own anchor (AC-11)', async () => {
    const [x, s1, s2, s3, f] = (await createIssues(5)) as [string, string, string, string, string];
    const result = await executor.execute(
      'issue.bulkUpdate',
      {
        updates: [
          { issue: s1, position: { after: x, before: f } },
          { issue: 'ENG-999998', position: { after: s1, before: f } },
          { issue: s2, position: { after: 'ENG-999998', before: f } },
          { issue: s3, position: { after: s2, before: f } },
        ],
      },
      engMember,
    );
    expect(result.ok).toBe(true);
    const { rows } = await h.pool.query<{ id: string }>(
      'SELECT id FROM issues WHERE id = ANY($1) ORDER BY sort_order COLLATE "C", id',
      [[x, s1, s2, s3, f]],
    );
    const order = rows.map((r) => r.id);
    expect(order.indexOf(x)).toBeLessThan(order.indexOf(s1));
    expect(order.indexOf(s1)).toBeLessThan(order.indexOf(s2));
    expect(order.indexOf(s2)).toBeLessThan(order.indexOf(s3));
    expect(order.indexOf(s3)).toBeLessThan(order.indexOf(f));
  });
});
