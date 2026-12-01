// PLAN-020 S5, AC-15 (the executor half), E35, SPEC-003 §6 and E5: a handler that throws
// `RespaceNeeded` is run again once in re-space mode, with `ctx.order.respace = true`, through
// `execute` and `executeSynced` alike. No Postgres: `scriptedPool` (skip-fixtures.ts) rolls back its
// own ledger and idempotency state on ROLLBACK, so a rerun is never mistaken for a replay. Not run
// yet (tests are paused for M2).
import { isJitter } from '@surface/domain';
import { Registry } from 'prom-client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HandlerContext } from '../src/executor/context.js';
import { INTERNAL_MESSAGE, RespaceNeeded, SurfaceError } from '../src/executor/errors.js';
import type { RateLimiter } from '../src/executor/rate-limit.js';
import { inTransaction } from '../src/executor/transaction.js';
import type { Pool } from '../src/db/pool.js';
import type * as Metrics from '../src/executor/metrics.js';
import { updateIssue } from '../src/handlers/issues/core.js';
import { memoryIssues } from './support/memory-issues.js';
import { clearLog, issueAt, ladder, orderOf } from './support/order-board.js';
import { ME, ORIGIN, scriptedPool, skipExecutor } from './skip-fixtures.js';

// A counter that can be made to throw, to show the call's outcome never depends on it.
const broken = vi.hoisted(() => ({ counter: false }));
vi.mock('../src/executor/metrics.js', async (importOriginal) => {
  const real = await importOriginal<typeof Metrics>();
  return {
    ...real,
    retryMetrics: (registry: Registry): Metrics.RetryMetrics => {
      const counter = real.retryMetrics(registry);
      return {
        count: (cause) => {
          if (broken.counter) throw new Error('metrics broke');
          counter.count(cause);
        },
      };
    },
  };
});
afterEach(() => {
  broken.counter = false;
});

const SENT = { issues: ['ENG-1', 'ENG-2', 'ENG-3'] };

function pgError(code: string): Error {
  return Object.assign(new Error('database error'), { code });
}

/** What a handler does on attempt `i`: throw the step, or finish when there is none. */
type Step = Error | undefined;

function script(steps: readonly Step[]) {
  const modes: boolean[] = [];
  const contexts: HandlerContext[] = [];
  const orders: HandlerContext['order'][] = [];
  const run = (ctx: HandlerContext) => {
    const step = steps[modes.length];
    modes.push(ctx.order.respace);
    contexts.push(ctx);
    orders.push(ctx.order);
    return step === undefined ? Promise.resolve({ skipped: 7, other: 'x' }) : Promise.reject(step);
  };
  return { run, modes, contexts, orders };
}

/** The same outcome whichever entry point ran the call. */
type Answer = { readonly status: 'ok' } | { readonly status: 'error'; readonly code: string };

const ENTRY_POINTS = ['execute', 'executeSynced'] as const;

async function call(
  entry: (typeof ENTRY_POINTS)[number],
  executor: ReturnType<typeof skipExecutor>,
  operation = 'issue.plainSkippedFixture',
  input: unknown = {},
  options: { readonly clientMutationId?: string } = {},
): Promise<Answer> {
  if (entry === 'execute') {
    const answer = await executor.execute(operation, input, ME, options);
    return answer.ok ? { status: 'ok' } : { status: 'error', code: answer.error.code };
  }
  const outcome = await executor.executeSynced(operation, input, ME, ORIGIN);
  if (outcome.kind === 'refused') return { status: 'error', code: outcome.error.code };
  if (outcome.kind === 'gap') throw new Error('unexpected gap');
  return outcome.result.status === 'ok'
    ? { status: 'ok' }
    : { status: 'error', code: outcome.result.error.code };
}

function count(log: readonly string[], word: string): number {
  return log.filter((line) => line.startsWith(word)).length;
}

describe.each(ENTRY_POINTS)('the RespaceNeeded rerun through %s', (entry) => {
  it('runs the handler again once with respace true, in a new transaction, and succeeds', async () => {
    const steps = script([new RespaceNeeded()]);
    const scripted = scriptedPool();
    const executor = skipExecutor(scripted.pool, { plain: steps.run });
    expect(await call(entry, executor)).toEqual({ status: 'ok' });
    expect(steps.modes).toEqual([false, true]);
    expect(count(scripted.log, 'BEGIN')).toBe(2);
    expect(count(scripted.log, 'ROLLBACK')).toBe(1);
    expect(count(scripted.log, 'COMMIT')).toBe(1);
  });

  it('waits for nothing: the backoff is never asked for', async () => {
    const asked: number[] = [];
    const executor = skipExecutor(
      scriptedPool().pool,
      { plain: script([new RespaceNeeded()]).run },
      {
        backoff: (attempt) => {
          asked.push(attempt);
          return 0;
        },
      },
    );
    expect(await call(entry, executor)).toEqual({ status: 'ok' });
    expect(asked).toEqual([]);
  });

  it('gives every attempt its own ctx, order and skip list; nothing carries over', async () => {
    const steps = script([new RespaceNeeded()]);
    const executor = skipExecutor(scriptedPool().pool, { plain: steps.run });
    await call(entry, executor);
    const [first, second] = steps.contexts;
    expect(first).not.toBe(second);
    expect(first?.skips).not.toBe(second?.skips);
    expect(steps.orders[0]).not.toBe(steps.orders[1]);
    expect(steps.orders.map((order) => order.respace)).toEqual([false, true]);
  });

  it('answers none of the skips a rolled-back attempt added', async () => {
    const modes: boolean[] = [];
    const scripted = scriptedPool();
    const executor = skipExecutor(scripted.pool, {
      issues: (ctx) => {
        modes.push(ctx.order.respace);
        if (!ctx.order.respace) {
          ctx.skips.add(0, new SurfaceError('NOT_FOUND', 'from the first attempt'));
          return Promise.reject(new RespaceNeeded());
        }
        ctx.skips.add(2, new SurfaceError('NOT_FOUND', 'from the rerun'));
        return Promise.resolve({ done: [] });
      },
    });
    if (entry === 'execute') {
      const answer = await executor.execute('issue.skipFixture', SENT, ME);
      expect(answer).toMatchObject({
        ok: true,
        result: { skipped: [{ index: 2, message: 'from the rerun' }] },
      });
      expect(JSON.stringify(answer)).not.toContain('from the first attempt');
    } else {
      const outcome = await executor.executeSynced('issue.skipFixture', SENT, ME, ORIGIN);
      expect(outcome).toMatchObject({
        kind: 'result',
        result: { status: 'ok', skipped: [{ index: 2, message: 'from the rerun' }] },
      });
      expect(JSON.stringify(scripted.recorded)).not.toContain('from the first attempt');
    }
    expect(modes).toEqual([false, true]);
  });

  it('takes one rate token for the call, not one more for the rerun', async () => {
    let taken = 0;
    const limiter: RateLimiter = {
      take: () => {
        taken += 1;
        return { allowed: true };
      },
    };
    const executor = skipExecutor(
      scriptedPool().pool,
      { plain: script([new RespaceNeeded()]).run },
      { rateLimiter: limiter },
    );
    expect(await call(entry, executor)).toEqual({ status: 'ok' });
    expect(taken).toBe(1);
  });

  it('is outside the 40001 and 40P01 budget: a call that used its retries can still re-space', async () => {
    // retries: 1. Attempt 1 fails 40001 (the whole budget), attempt 2 asks to re-space.
    const steps = script([pgError('40001'), new RespaceNeeded()]);
    const executor = skipExecutor(scriptedPool().pool, { plain: steps.run }, { retries: 1 });
    expect(await call(entry, executor)).toEqual({ status: 'ok' });
    expect(steps.modes).toEqual([false, false, true]);
  });

  it('is not a retry: a 40001 after the rerun still has the whole budget', async () => {
    // retries: 1. The rerun must not use it up, or the 40001 after it would end as CONFLICT.
    const steps = script([new RespaceNeeded(), pgError('40001')]);
    const executor = skipExecutor(scriptedPool().pool, { plain: steps.run }, { retries: 1 });
    expect(await call(entry, executor)).toEqual({ status: 'ok' });
    expect(steps.modes).toEqual([false, true, true]);
  });

  it('keeps re-space mode on when the rerun then fails with 40001 or 40P01', async () => {
    const steps = script([new RespaceNeeded(), pgError('40001'), pgError('40P01')]);
    const executor = skipExecutor(scriptedPool().pool, { plain: steps.run });
    expect(await call(entry, executor)).toEqual({ status: 'ok' });
    // A lost mode would show here as `false`, and the real handler would throw RespaceNeeded again.
    expect(steps.modes).toEqual([false, true, true, true]);
  });

  it('keeps re-space mode on when the rerun fails at COMMIT with 40001', async () => {
    const steps = script([new RespaceNeeded()]);
    const executor = skipExecutor(scriptedPool({ failCommits: 1 }).pool, { plain: steps.run });
    expect(await call(entry, executor)).toEqual({ status: 'ok' });
    expect(steps.modes).toEqual([false, true, true]);
  });

  it('answers INTERNAL when re-space mode asks again; the API keeps nothing, sync saves the INTERNAL error (E35)', async () => {
    const steps = script([new RespaceNeeded(), new RespaceNeeded()]);
    const scripted = scriptedPool();
    const executor = skipExecutor(scripted.pool, { plain: steps.run });
    expect(
      await call(entry, executor, 'issue.plainSkippedFixture', {}, { clientMutationId: 'c1' }),
    ).toEqual({ status: 'error', code: 'INTERNAL' });
    expect(steps.modes).toEqual([false, true]);
    if (entry === 'execute') {
      // The API path: no stored result, no idempotency row, nothing committed.
      expect(scripted.recorded).toEqual([]);
      expect(scripted.idempotencyStored).toEqual([]);
      expect(count(scripted.log, 'COMMIT')).toBe(0);
    } else {
      // The sync path (user decision 2026-12-01): one INTERNAL saved, committed.
      expect(scripted.recorded).toEqual([
        { seq: 1, status: 'error', error: { code: 'INTERNAL', message: INTERNAL_MESSAGE } },
      ]);
      expect(count(scripted.log, 'COMMIT')).toBe(1);
    }
  });

  it('never stores RespaceNeeded as a result: the one result is the rerun’s', async () => {
    const scripted = scriptedPool();
    const executor = skipExecutor(scripted.pool, { plain: script([new RespaceNeeded()]).run });
    expect(
      await call(entry, executor, 'issue.plainSkippedFixture', {}, { clientMutationId: 'c2' }),
    ).toEqual({ status: 'ok' });
    if (entry === 'executeSynced') {
      expect(scripted.recorded).toHaveLength(1);
      expect(scripted.recorded[0]).toMatchObject({ seq: 1, status: 'ok' });
    } else {
      expect(scripted.idempotencyStored).toHaveLength(1);
    }
  });

  it('counts the rerun once, with the cause respace', async () => {
    const registry = new Registry();
    const executor = skipExecutor(
      scriptedPool().pool,
      { plain: script([new RespaceNeeded(), pgError('40P01')]).run },
      { metrics: registry },
    );
    expect(await call(entry, executor)).toEqual({ status: 'ok' });
    const text = await registry.metrics();
    expect(text).toContain('surface_executor_retries_total{cause="respace"} 1');
    expect(text).toContain('surface_executor_retries_total{cause="deadlock"} 1');
    expect(text).toContain('surface_executor_retries_total{cause="serialization"} 0');
  });

  it('does not count the second RespaceNeeded as another rerun', async () => {
    const registry = new Registry();
    const executor = skipExecutor(
      scriptedPool().pool,
      { plain: script([new RespaceNeeded(), new RespaceNeeded()]).run },
      { metrics: registry },
    );
    await call(entry, executor);
    expect(await registry.metrics()).toContain('surface_executor_retries_total{cause="respace"} 1');
  });

  it('runs a handler that never asks exactly once, in normal mode', async () => {
    const steps = script([]);
    const scripted = scriptedPool();
    const executor = skipExecutor(scripted.pool, { plain: steps.run });
    expect(await call(entry, executor)).toEqual({ status: 'ok' });
    expect(steps.modes).toEqual([false]);
    expect(count(scripted.log, 'ROLLBACK')).toBe(0);
  });
});

describe.each(ENTRY_POINTS)('more RespaceNeeded cases through %s', (entry) => {
  it('ends as CONFLICT when the retries run out after the rerun, in re-space mode, counting every cause', async () => {
    const registry = new Registry();
    const asked: number[] = [];
    const steps = script([new RespaceNeeded(), pgError('40001'), pgError('40001')]);
    const scripted = scriptedPool();
    const executor = skipExecutor(
      scripted.pool,
      { plain: steps.run },
      {
        retries: 1,
        metrics: registry,
        backoff: (attempt) => {
          asked.push(attempt);
          return 0;
        },
      },
    );
    expect(await call(entry, executor)).toEqual({ status: 'error', code: 'CONFLICT' });
    // The rerun is not a retry: the one real retry is the only wait, and the mode never drops.
    expect(steps.modes).toEqual([false, true, true]);
    expect(asked).toEqual([1]);
    expect(scripted.recorded).toEqual([]);
    const text = await registry.metrics();
    expect(text).toContain('surface_executor_retries_total{cause="respace"} 1');
    expect(text).toContain('surface_executor_retries_total{cause="serialization"} 2');
    expect(text).toContain('surface_executor_retries_total{cause="deadlock"} 0');
  });

  it('still reruns once, with the right result, when the retry counter throws', async () => {
    broken.counter = true;
    const steps = script([new RespaceNeeded()]);
    const executor = skipExecutor(
      scriptedPool().pool,
      { plain: steps.run },
      { metrics: new Registry() },
    );
    expect(await call(entry, executor)).toEqual({ status: 'ok' });
    expect(steps.modes).toEqual([false, true]);
  });

  it('does not rerun when ROLLBACK fails: the connection is destroyed, INTERNAL, nothing saved', async () => {
    const inner = scriptedPool();
    const released: unknown[] = [];
    type Client = { query(q: unknown, v?: unknown): Promise<unknown> };
    const source = inner.pool as unknown as { connect(): Promise<Client> };
    const pool = {
      connect: async () => {
        const client = await source.connect();
        return {
          query: (q: unknown, v?: unknown) =>
            q === 'ROLLBACK'
              ? Promise.reject(new Error('secret rollback detail'))
              : client.query(q, v),
          release: (error?: unknown) => void released.push(error),
        };
      },
    } as unknown as Pool;
    const steps = script([new RespaceNeeded()]);
    const executor = skipExecutor(pool, { plain: steps.run });
    const error =
      entry === 'execute'
        ? await executor
            .execute('issue.plainSkippedFixture', {}, ME)
            .then((a) => (a.ok ? undefined : a.error))
        : await executor
            .executeSynced('issue.plainSkippedFixture', {}, ME, ORIGIN)
            .then((o) => (o.kind === 'refused' ? o.error : undefined));
    expect(error?.code).toBe('INTERNAL');
    expect(JSON.stringify(error)).not.toMatch(/secret|rollback|re-space|RespaceNeeded/i);
    expect(steps.modes).toEqual([false]);
    // Destroyed, not returned to the pool: `release` got the error.
    expect(released).toHaveLength(1);
    expect(released[0]).toBeInstanceOf(Error);
    expect(count(inner.log, 'BEGIN')).toBe(1);
    expect(count(inner.log, 'COMMIT')).toBe(0);
    expect(inner.recorded).toEqual([]);
    expect(inner.idempotencyStored).toEqual([]);
  });
});

describe('ctx.order (PLAN-020 S5)', () => {
  it('carries the injected key limit, jitter and random source; the limit defaults to 128', async () => {
    const seen: { max: number; jitter: string; random: number }[] = [];
    const run = (ctx: HandlerContext) => {
      seen.push({
        max: ctx.order.maxKeyLength,
        jitter: ctx.order.jitter(),
        random: ctx.order.random(10),
      });
      return Promise.resolve({ skipped: 7, other: 'x' });
    };
    await skipExecutor(
      scriptedPool().pool,
      { plain: run },
      { orderKeyMaxLength: 12, orderJitter: () => 'JJJ', orderRandom: (bound) => bound - 1 },
    ).execute('issue.plainSkippedFixture', {}, ME);
    await skipExecutor(scriptedPool().pool, { plain: run }).execute(
      'issue.plainSkippedFixture',
      {},
      ME,
    );
    expect(seen[0]).toEqual({ max: 12, jitter: 'JJJ', random: 9 });
    expect(seen[1]?.max).toBe(128);
    // Production sources: a valid jitter and an integer inside the bound.
    expect(isJitter(seen[1]?.jitter ?? '')).toBe(true);
    expect(Number.isInteger(seen[1]?.random)).toBe(true);
    expect(seen[1]?.random).toBeGreaterThanOrEqual(0);
    expect(seen[1]?.random).toBeLessThan(10);
  });
});

describe('inTransaction and RespaceNeeded', () => {
  function fakePool(): { pool: Pool; statements: string[] } {
    const statements: string[] = [];
    const client = {
      query: (text: string) => {
        statements.push(text.split(' ')[0] ?? '');
        return Promise.resolve({ rows: [], rowCount: 0 });
      },
      release() {},
    };
    return { pool: { connect: () => Promise.resolve(client) } as unknown as Pool, statements };
  }
  const options = { readOnly: false, retries: 3, backoff: () => 0 };

  it('still reruns, once and with the mode on, when the counter throws', async () => {
    const { pool, statements } = fakePool();
    const modes: boolean[] = [];
    const result = await inTransaction(
      pool,
      {
        ...options,
        onRetryCause: () => {
          throw new Error('metrics broke');
        },
      },
      (_client, { respace }) => {
        modes.push(respace);
        return respace ? Promise.resolve('done') : Promise.reject(new RespaceNeeded());
      },
    );
    expect(result).toBe('done');
    expect(modes).toEqual([false, true]);
    expect(statements.filter((s) => s === 'ROLLBACK')).toHaveLength(1);
  });

  it('does not wait before the rerun', async () => {
    const { pool } = fakePool();
    let waits = 0;
    await inTransaction(
      pool,
      {
        ...options,
        backoff: () => {
          waits += 1;
          return 0;
        },
      },
      (_client, { respace }) =>
        respace ? Promise.resolve('done') : Promise.reject(new RespaceNeeded()),
    );
    expect(waits).toBe(0);
  });

  it('throws a plain error, not RespaceNeeded, when re-space mode asks again', async () => {
    const { pool } = fakePool();
    const error = await inTransaction(pool, options, () =>
      Promise.reject(new RespaceNeeded()),
    ).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(RespaceNeeded);
    expect(error).not.toBeInstanceOf(SurfaceError);
  });
});

// PLAN-020 S11: the real `issue.update` rules (`updateIssue`) as the handler, with the key limit at
// 6, through both entry points: the first attempt throws `RespaceNeeded` before any write, the
// rerun re-spaces and succeeds.
describe.each(ENTRY_POINTS)('issue.update with position and a long key, through %s', (entry) => {
  it('is rerun once in re-space mode and succeeds, with nothing written by the first attempt', async () => {
    const m = memoryIssues();
    m.maxKeyLength = 6;
    const rows = await ladder(m, 30);
    const moved = await issueAt(m, 'a0zzJ');
    clearLog(m);
    const a = rows[9];
    if (a === undefined) throw new Error('fixture');
    const before = orderOf(m).filter((id) => id !== moved.id);
    const modes: boolean[] = [];
    const writesAtStart: number[] = [];
    const run = async (ctx: HandlerContext) => {
      modes.push(ctx.order.respace);
      writesAtStart.push(m.writes.length);
      await updateIssue(
        { ...m.ctx, order: ctx.order },
        {
          issueId: moved.id,
          teamId: moved.teamId,
          addLabelIds: [],
          removeLabelIds: [],
          position: { afterId: a.id },
        },
      );
      return { skipped: 7, other: 'x' };
    };
    const executor = skipExecutor(scriptedPool().pool, { plain: run }, { orderKeyMaxLength: 6 });
    expect(await call(entry, executor)).toEqual({ status: 'ok' });
    expect(modes).toEqual([false, true]);
    // The rerun began with nothing written: the first attempt wrote nothing.
    expect(writesAtStart).toEqual([0, 0]);
    const after = orderOf(m);
    expect(after.filter((id) => id !== moved.id)).toEqual(before);
    expect(after.indexOf(moved.id)).toBe(after.indexOf(a.id) + 1);
  });
});

// PLAN-020 S11, E35 (user decision, 2026-12-01): a second `RespaceNeeded` in sync is saved as
// `INTERNAL`; the request path is unchanged.
describe('a second RespaceNeeded in sync', () => {
  const RESEND = { ...ORIGIN };
  const saved = (seq: number) => ({
    seq,
    status: 'error',
    error: { code: 'INTERNAL', message: INTERNAL_MESSAGE },
  });

  it('saves exactly INTERNAL, in the order savepoint rollback, save, commit, with no events and no handler rerun', async () => {
    const steps = script([new RespaceNeeded(), new RespaceNeeded()]);
    const scripted = scriptedPool();
    const executor = skipExecutor(scripted.pool, { plain: steps.run });
    const outcome = await executor.executeSynced('issue.plainSkippedFixture', {}, ME, RESEND);
    expect(outcome.kind).toBe('result');
    expect(outcome.kind === 'result' ? outcome.result : undefined).toEqual(saved(1));
    expect(scripted.recorded).toEqual([saved(1)]);
    const log = scripted.log;
    const last = log.slice(log.findLastIndex((l) => l.startsWith('BEGIN')));
    const at = (w: string) => last.findIndex((l) => l.startsWith(w));
    expect(at('ROLLBACK TO')).toBeGreaterThan(-1);
    expect(at('UPDATE client_mutations')).toBeGreaterThan(at('ROLLBACK TO'));
    expect(at('COMMIT')).toBeGreaterThan(at('UPDATE client_mutations'));
  });

  it('runs the next seq after it, and a resend of the same seq returns the saved error without running the handler', async () => {
    const steps = script([new RespaceNeeded(), new RespaceNeeded()]);
    const scripted = scriptedPool();
    const executor = skipExecutor(scripted.pool, { plain: steps.run });
    await executor.executeSynced('issue.plainSkippedFixture', {}, ME, RESEND);
    const ran = steps.modes.length;
    const next = await executor.executeSynced('issue.plainSkippedFixture', {}, ME, {
      ...RESEND,
      seq: 2,
    });
    expect(next.kind === 'result' ? next.result.status : undefined).toBe('ok');
    const again = await executor.executeSynced('issue.plainSkippedFixture', {}, ME, RESEND);
    expect(again.kind === 'result' ? again.result : undefined).toEqual(saved(1));
    expect(steps.modes.length).toBe(ran + 1);
  });

  it('does not save for the first ask: the first attempt leaves nothing and the rerun works', async () => {
    const steps = script([new RespaceNeeded()]);
    const scripted = scriptedPool();
    const executor = skipExecutor(scripted.pool, { plain: steps.run });
    const outcome = await executor.executeSynced('issue.plainSkippedFixture', {}, ME, RESEND);
    expect(outcome.kind === 'result' ? outcome.result.status : undefined).toBe('ok');
    expect(scripted.recorded).toHaveLength(1);
    expect(steps.modes).toEqual([false, true]);
  });

  it('after thrown once, then 40001, then thrown again: the rerun keeps respace and one INTERNAL is saved', async () => {
    const steps = script([new RespaceNeeded(), pgError('40001'), new RespaceNeeded()]);
    const scripted = scriptedPool();
    const executor = skipExecutor(scripted.pool, { plain: steps.run });
    const outcome = await executor.executeSynced('issue.plainSkippedFixture', {}, ME, RESEND);
    expect(outcome.kind === 'result' ? outcome.result : undefined).toEqual(saved(1));
    expect(steps.modes).toEqual([false, true, true]);
    expect(scripted.recorded).toEqual([saved(1)]);
  });

  it('saves INTERNAL, not CONFLICT, when the request carried a 23503 cause', async () => {
    const asks = new RespaceNeeded();
    Object.defineProperty(asks, 'cause', { value: pgError('23503') });
    const scripted = scriptedPool();
    const executor = skipExecutor(scripted.pool, {
      plain: script([new RespaceNeeded(), asks]).run,
    });
    const outcome = await executor.executeSynced('issue.plainSkippedFixture', {}, ME, RESEND);
    expect(outcome.kind === 'result' ? outcome.result : undefined).toEqual(saved(1));
  });

  it('saves nothing when saving the error fails, and a 40001 there reruns the whole call with respace still true', async () => {
    const steps = script([new RespaceNeeded(), new RespaceNeeded(), new RespaceNeeded()]);
    const scripted = scriptedPool({ recordFailures: [pgError('40001')] });
    const executor = skipExecutor(scripted.pool, { plain: steps.run });
    const outcome = await executor.executeSynced('issue.plainSkippedFixture', {}, ME, RESEND);
    expect(outcome.kind === 'result' ? outcome.result : undefined).toEqual(saved(1));
    expect(steps.modes).toEqual([false, true, true]);
    expect(scripted.recorded).toEqual([saved(1)]);
  });

  it('saves nothing when the commit fails with a plain error', async () => {
    const steps = script([new RespaceNeeded(), new RespaceNeeded()]);
    const scripted = scriptedPool({ recordFailures: [new Error('disk')] });
    const executor = skipExecutor(scripted.pool, { plain: steps.run });
    const outcome = await executor.executeSynced('issue.plainSkippedFixture', {}, ME, RESEND);
    expect(outcome.kind).toBe('refused');
    expect(scripted.recorded).toEqual([]);
  });

  it('saves nothing for an API key actor: the actor check stays first', async () => {
    const steps = script([]);
    const scripted = scriptedPool();
    const executor = skipExecutor(scripted.pool, { plain: steps.run });
    const outcome = await executor.executeSynced(
      'issue.plainSkippedFixture',
      {},
      { ...ME, kind: 'apiKey' } as never,
      RESEND,
    );
    expect(outcome.kind).toBe('refused');
    expect(scripted.recorded).toEqual([]);
  });
});
