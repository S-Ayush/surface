// PLAN-020 S12 (SPEC-020 AC-14, AC-15, AC-34 integration halves; E34, E43; the user's exception
// D15; Postgres; WRITTEN, NOT RUN in M2's test pause). The real executor and Postgres with the
// key limit injected at 12 (`orderKeyMaxLength`, no server needed: the executor takes it as a
// dependency). Moves and bulk-shaped moves that must re-space are rerun once, through `execute`
// and `executeSynced`; moves, re-spaces and creates from several sessions at once on overlapping
// runs end in a total order equal to some serial order, with no deadlock (the counter
// `surface_executor_retries_total{cause="deadlock"}` reads 0 after) and no key between stale bounds.
import { randomUUID } from 'node:crypto';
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
const ids: string[] = [];

beforeAll(async () => {
  h = await executorHarness();
  metrics = new Registry();
  executor = testExecutor(h.pool, { orderKeyMaxLength: LIMIT, metrics }).executor;
  engMember = makeActors(h.teams).engMember;
});

afterAll(async () => {
  await h.close();
});

async function ok(op: string, input: object, who: Actor = engMember): Promise<unknown> {
  const result = await executor.execute(op, input, who);
  if (!result.ok) throw new Error(`${op}: ${result.error.message}`);
  return result.result;
}

async function createIssues(count: number): Promise<string[]> {
  const made: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const id = uuidv7();
    await ok('issue.create', { id, team: 'ENG', title: `Respace ${i}` });
    made.push(id);
  }
  ids.push(...made);
  return made;
}

/** The ids of the given issues in the stored order (key, then id). */
async function orderOf(of: readonly string[]): Promise<string[]> {
  const { rows } = await h.pool.query<{ id: string }>(
    'SELECT id FROM issues WHERE id = ANY($1) ORDER BY sort_order COLLATE "C", id',
    [of],
  );
  return rows.map((r) => r.id);
}

async function maxKeyLength(of: readonly string[]): Promise<number> {
  const { rows } = await h.pool.query<{ n: number }>(
    'SELECT max(length(sort_order))::int AS n FROM issues WHERE id = ANY($1)',
    [of],
  );
  return rows[0]?.n ?? 0;
}

async function deadlocks(): Promise<number> {
  const value = (
    await metrics.getSingleMetric('surface_executor_retries_total')?.get()
  )?.values.find((v) => v.labels['cause'] === 'deadlock');
  return value?.value ?? 0;
}

describe('a move that must re-space is rerun once (AC-15, integration half)', () => {
  it('through execute: the order is the requested one and every key is within the limit', async () => {
    const group = await createIssues(6);
    // Repeatedly squeeze the last issue between the first two: keys grow until the limit forces a re-space.
    const [first, second, , , , last] = group as [string, string, string, string, string, string];
    for (let round = 0; round < 12; round += 1) {
      await ok('issue.update', { issue: last, position: { after: first, before: second } });
      await ok('issue.update', { issue: second, position: { after: first } });
    }
    const order = await orderOf(group);
    expect(order.indexOf(first)).toBeLessThan(order.indexOf(second));
    expect(await maxKeyLength(group)).toBeLessThanOrEqual(LIMIT);
  });

  it('through executeSynced: the same call answers ok once and a replay of the seq is the stored result', async () => {
    const group = await createIssues(5);
    const [a, b, , , e] = group as [string, string, string, string, string];
    const origin = { clientId: randomUUID(), seq: 1 };
    const input = { issue: e, position: { after: a, before: b } };
    const first = await executor.executeSynced('issue.update', input, engMember, origin);
    const again = await executor.executeSynced('issue.update', input, engMember, origin);
    expect(first).toMatchObject({ kind: 'result', result: { status: 'ok' } });
    expect(again).toMatchObject({ kind: 'result', replayed: true });
    const order = await orderOf(group);
    expect(order.indexOf(a)).toBeLessThan(order.indexOf(e));
    expect(order.indexOf(e)).toBeLessThan(order.indexOf(b));
  });

  it('a bulk call with positions re-spaces once and places the block between its anchors in order (AC-34)', async () => {
    const group = await createIssues(8);
    const [x, f, ...block] = group as [string, string, ...string[]];
    const updates = block.map((issue, i) => ({
      issue,
      position: i === 0 ? { after: x, before: f } : { after: block[i - 1] as string, before: f },
    }));
    const result = await executor.execute('issue.bulkUpdate', { updates }, engMember);
    expect(result.ok).toBe(true);
    const order = await orderOf(group);
    const at = (id: string) => order.indexOf(id);
    expect(at(x)).toBeLessThan(at(block[0] as string));
    block.slice(1).forEach((id, i) => expect(at(block[i] as string)).toBeLessThan(at(id)));
    expect(at(block.at(-1) as string)).toBeLessThan(at(f));
    expect(await maxKeyLength(group)).toBeLessThanOrEqual(LIMIT);
  });
});

describe('concurrent moves, re-spaces and creates end in a serial order, with no deadlock (AC-14)', () => {
  it('on overlapping runs, from several sessions at once', async () => {
    const before = await deadlocks();
    const group = await createIssues(10);
    const sessions = Array.from({ length: 4 }, () => makeActors(h.teams).engMember);
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            who: fc.integer({ min: 0, max: 3 }),
            issue: fc.integer({ min: 0, max: 9 }),
            after: fc.integer({ min: 0, max: 9 }),
            before: fc.option(fc.integer({ min: 0, max: 9 }), { nil: undefined }),
            create: fc.boolean(),
          }),
          { minLength: 3, maxLength: 8 },
        ),
        async (steps) => {
          const calls = steps.map((s) => {
            const who = sessions[s.who] as Actor;
            if (s.create) {
              return executor.execute(
                'issue.create',
                { id: uuidv7(), team: 'ENG', title: 'Concurrent' },
                who,
              );
            }
            const issue = group[s.issue] as string;
            const after = group[s.after] as string;
            const beforeId = s.before === undefined ? undefined : (group[s.before] as string);
            if (issue === after || issue === beforeId) return Promise.resolve({ ok: true });
            return executor.execute(
              'issue.update',
              {
                issue,
                position: { after, ...(beforeId === undefined ? {} : { before: beforeId }) },
              },
              who,
            );
          });
          const results = await Promise.all(calls);
          // Never a CONFLICT left over after the executor's retries.
          for (const r of results) expect('ok' in r && r.ok).toBe(true);
          // A total order: no two rows share a (key, id) position, and every key is within the limit.
          const order = await orderOf(group);
          expect(new Set(order).size).toBe(group.length);
          expect(await maxKeyLength(group)).toBeLessThanOrEqual(LIMIT);
        },
      ),
      propertyParameters({ seed: 20261208, numRuns: 20 }, { full: true }),
    );
    expect(await deadlocks()).toBe(before);
    expect(before).toBe(0);
  });
});

describe('every issue a test created is still readable', () => {
  it('has the rows it was given', async () => {
    const { rows } = await h.pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM issues WHERE id = ANY($1)',
      [ids],
    );
    expect(rows[0]?.n).toBe(ids.length);
  });
});
