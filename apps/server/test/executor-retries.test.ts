// `surface_executor_retries_total{cause}` (SPEC-022 §6.2 item 5, PLAN-022 S2): every detected
// failure of a cause counts, the final attempt that ends as CONFLICT included. No database: the
// fake client answers BEGIN, COMMIT and ROLLBACK.
import { systemActor } from '@surface/domain';
import { createRegistry, defineOperation } from '@surface/operations';
import { pino } from 'pino';
import { Registry } from 'prom-client';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Pool } from '../src/db/pool.js';
import { handler } from '../src/executor/context.js';
import { createExecutor } from '../src/executor/execute.js';
import { noRetryMetrics, retryMetrics, type RetryCause } from '../src/executor/metrics.js';
import { inTransaction, transactionRunner } from '../src/executor/transaction.js';

function pgError(code: string): Error {
  return Object.assign(new Error('database error'), { code });
}

interface Fake {
  readonly pool: Pool;
  readonly statements: string[];
}

/** `commitError` makes COMMIT fail once, as a deferred constraint or serialization check can. */
function fakePool(commitError?: Error): Fake {
  const statements: string[] = [];
  let commitFailures = commitError ? 1 : 0;
  const client = {
    query: (text: string) => {
      statements.push(text.split(' ')[0] ?? '');
      if (text === 'COMMIT' && commitError && commitFailures-- > 0)
        return Promise.reject(commitError);
      return Promise.resolve({ rows: [], rowCount: 0 });
    },
    release() {},
  };
  return { pool: { connect: () => Promise.resolve(client) } as unknown as Pool, statements };
}

const options = { readOnly: false, retries: 3, backoff: () => 0 };

/** Fails with `errors[i]` on attempt i, then succeeds. Returns the attempts and causes counted. */
async function run(errors: readonly unknown[], fake: Fake = fakePool()) {
  const causes: RetryCause[] = [];
  let attempts = 0;
  const outcome = await inTransaction(
    fake.pool,
    { ...options, onRetryCause: (c) => causes.push(c) },
    () => {
      const error = errors[attempts++];
      return error instanceof Error ? Promise.reject(error) : Promise.resolve('done');
    },
  ).then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  return { outcome, causes, attempts, fake };
}

describe('inTransaction retry causes', () => {
  it('counts one serialization failure when the rerun then succeeds', async () => {
    const r = await run([pgError('40001')]);
    expect(r.outcome).toEqual({ value: 'done' });
    expect(r.causes).toEqual(['serialization']);
    expect(r.attempts).toBe(2);
  });

  it('counts one deadlock when the rerun then succeeds', async () => {
    const r = await run([pgError('40P01')]);
    expect(r.outcome).toEqual({ value: 'done' });
    expect(r.causes).toEqual(['deadlock']);
  });

  it('counts each failure by its own cause across reruns', async () => {
    const r = await run([pgError('40001'), pgError('40P01'), pgError('40001')]);
    expect(r.causes).toEqual(['serialization', 'deadlock', 'serialization']);
    expect(r.outcome).toEqual({ value: 'done' });
  });

  it('counts the final attempt too: reruns plus one when the budget runs out as CONFLICT', async () => {
    const r = await run([40001, 40001, 40001, 40001].map(() => pgError('40P01')));
    expect(r.attempts).toBe(4);
    expect(r.causes).toEqual(['deadlock', 'deadlock', 'deadlock', 'deadlock']);
    expect(r.outcome).toMatchObject({ error: { code: 'CONFLICT' } });
  });

  it('counts a database error wrapped in `cause`', async () => {
    const wrapped = new Error('Failed query', { cause: pgError('40P01') });
    const r = await run([wrapped]);
    expect(r.causes).toEqual(['deadlock']);
    expect(r.outcome).toEqual({ value: 'done' });
  });

  it('counts a failure of COMMIT itself', async () => {
    const r = await run([], fakePool(pgError('40001')));
    expect(r.causes).toEqual(['serialization']);
    expect(r.attempts).toBe(2);
    expect(r.outcome).toEqual({ value: 'done' });
  });

  it('counts nothing for errors that do not retry', async () => {
    const other = pgError('23505');
    const r = await run([other]);
    expect(r.causes).toEqual([]);
    expect(r.attempts).toBe(1);
    expect(r.outcome).toEqual({ error: other });
  });

  it('does not change attempts, rollbacks or the outcome when the counter throws', async () => {
    const fake = fakePool();
    let attempts = 0;
    const result = await inTransaction(
      fake.pool,
      {
        ...options,
        onRetryCause: () => {
          throw new Error('metrics broke');
        },
      },
      () => (attempts++ < 2 ? Promise.reject(pgError('40001')) : Promise.resolve('done')),
    );
    expect(result).toBe('done');
    expect(attempts).toBe(3);
    expect(fake.statements.filter((s) => s === 'ROLLBACK')).toHaveLength(2);
  });

  it('rolls back after every failed attempt, counted or not', async () => {
    const r = await run([pgError('40001'), pgError('40P01')]);
    expect(r.fake.statements.filter((s) => s === 'ROLLBACK')).toHaveLength(2);
  });

  it('is not counted by transactionRunner (the auth routes)', async () => {
    const fake = fakePool();
    let attempts = 0;
    const withTransaction = transactionRunner(fake.pool, { backoff: () => 0 });
    await withTransaction(() =>
      attempts++ < 1 ? Promise.reject(pgError('40001')) : Promise.resolve('ok'),
    );
    expect(attempts).toBe(2);
    // No `onRetryCause` there, so nothing could be counted; the run above did not throw.
  });
});

describe('retryMetrics', () => {
  it('shows all three causes at 0 on a fresh registry', async () => {
    const registry = new Registry();
    retryMetrics(registry);
    const text = await registry.metrics();
    for (const cause of ['serialization', 'deadlock', 'respace']) {
      expect(text).toContain(`surface_executor_retries_total{cause="${cause}"} 0`);
    }
  });

  it('counts respace once per call', async () => {
    const registry = new Registry();
    const counter = retryMetrics(registry);
    counter.count('respace');
    counter.count('respace');
    const text = await registry.metrics();
    expect(text).toContain('surface_executor_retries_total{cause="respace"} 2');
    expect(text).toContain('surface_executor_retries_total{cause="deadlock"} 0');
  });

  it('shares one counter between two instances on one registry (no double registration)', async () => {
    const registry = new Registry();
    const a = retryMetrics(registry);
    const b = retryMetrics(registry);
    a.count('deadlock');
    b.count('deadlock');
    expect(await registry.metrics()).toContain(
      'surface_executor_retries_total{cause="deadlock"} 2',
    );
  });

  it('does nothing when metrics are off', () => {
    expect(() => noRetryMetrics.count('deadlock')).not.toThrow();
  });
});

describe('createExecutor', () => {
  const ping = defineOperation({
    name: 'issue.pingFixture',
    kind: 'query',
    domain: 'issue',
    summary: 'Ping (fixture)',
    description: 'Test fixture: a query whose handler fails the way the test says.',
    keywords: ['ping fixture', 'retry fixture'],
    input: z.object({}),
    output: z.object({ ok: z.boolean() }),
    permission: () => true,
    destructive: false,
    examples: [{}],
  });

  function build(failures: number, code: string, metrics?: Registry) {
    let calls = 0;
    const executor = createExecutor({
      pool: fakePool().pool,
      registry: createRegistry([ping]),
      handlers: [
        handler(ping, () =>
          calls++ < failures ? Promise.reject(pgError(code)) : Promise.resolve({ ok: true }),
        ),
      ],
      log: pino({ level: 'silent' }),
      allowInternal: true,
      syncedModels: [],
      backoff: () => 0,
      ...(metrics ? { metrics } : {}),
    });
    return { executor, calls: () => calls };
  }

  // `testApp` has no operations, so no executor: this is what `/metrics` serves when enabled.
  it('registers the counter with all three causes on the metrics registry, and not without one', async () => {
    const registry = new Registry();
    build(0, '40001', registry);
    const text = await registry.metrics();
    for (const cause of ['serialization', 'deadlock', 'respace']) {
      expect(text).toContain(`surface_executor_retries_total{cause="${cause}"} 0`);
    }
    const none = new Registry();
    build(0, '40001');
    expect(await none.metrics()).not.toContain('surface_executor_retries_total');
  });

  it('counts a recovered deadlock once and the call succeeds', async () => {
    const registry = new Registry();
    const { executor } = build(1, '40P01', registry);
    expect(await executor.execute('issue.pingFixture', {}, systemActor())).toMatchObject({
      ok: true,
    });
    const text = await registry.metrics();
    expect(text).toContain('surface_executor_retries_total{cause="deadlock"} 1');
    expect(text).toContain('surface_executor_retries_total{cause="serialization"} 0');
  });

  it('counts reruns plus the final attempt when every attempt fails, and answers CONFLICT', async () => {
    const registry = new Registry();
    const { executor, calls } = build(99, '40001', registry);
    expect(await executor.execute('issue.pingFixture', {}, systemActor())).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT' },
    });
    expect(calls()).toBe(4);
    expect(await registry.metrics()).toContain(
      'surface_executor_retries_total{cause="serialization"} 4',
    );
  });

  it('runs the same with no registry (metrics off): same attempts, same outcome', async () => {
    const { executor, calls } = build(99, '40P01');
    expect(await executor.execute('issue.pingFixture', {}, systemActor())).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT' },
    });
    expect(calls()).toBe(4);
  });
});
