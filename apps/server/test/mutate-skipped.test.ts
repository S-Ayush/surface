// `skipped` in a `/sync/mutate` result (PLAN-022 S5, AC-12): the real `executeSynced` over a scripted
// connection that records `recordResult`'s argument and replays it. Not run yet (tests paused).
import { mutationResultSchema } from '@surface/sync-protocol';
import { describe, expect, it } from 'vitest';
import { SurfaceError } from '../src/executor/errors.js';
import { ME, ORIGIN, scriptedPool, skipExecutor } from './skip-fixtures.js';

const SENT = { issues: ['ENG-1', 'eng-2', 'ENG-3'] };
const SYNC_SKIPPED = [
  { index: 1, code: 'NOT_FOUND', message: 'Issue "eng-2" not found.', path: ['status'] },
];

function executorSkippingOne(scripted = scriptedPool()) {
  const runs = { count: 0 };
  const executor = skipExecutor(scripted.pool, {
    issues: (ctx) => {
      runs.count += 1;
      ctx.skips.add(1, new SurfaceError('NOT_FOUND', 'Issue "eng-2" not found.'), ['status']);
      return Promise.resolve({ done: [] });
    },
  });
  return { executor, scripted, runs };
}

describe('executeSynced and skipped', () => {
  it('stores skipped without the reference, and the result carries the same list', async () => {
    const { executor, scripted } = executorSkippingOne();
    const outcome = await executor.executeSynced('issue.skipFixture', SENT, ME, ORIGIN);
    expect(outcome).toMatchObject({
      kind: 'result',
      result: { seq: 1, status: 'ok', skipped: SYNC_SKIPPED },
    });
    expect(scripted.recorded).toHaveLength(1);
    const stored = scripted.recorded[0];
    expect(stored).toMatchObject({ skipped: SYNC_SKIPPED });
    expect(JSON.stringify(stored)).not.toContain('"issue"');
  });

  it('uses the same checked list as the API answer, but for the reference', async () => {
    const { executor } = executorSkippingOne();
    const synced = await executor.executeSynced('issue.skipFixture', SENT, ME, ORIGIN);
    const api = await executor.execute('issue.skipFixture', SENT, ME);
    if (synced.kind !== 'result' || synced.result.status !== 'ok' || !api.ok) {
      throw new Error('both calls should succeed');
    }
    expect(api.result).toMatchObject({
      skipped: (synced.result.skipped ?? []).map((entry) => ({ ...entry, issue: 'eng-2' })),
    });
  });

  it('always has skipped for an operation with skips: [] when nothing was skipped', async () => {
    const scripted = scriptedPool();
    const executor = skipExecutor(scripted.pool, {});
    const outcome = await executor.executeSynced('issue.skipFixture', SENT, ME, ORIGIN);
    expect(outcome).toMatchObject({ kind: 'result', result: { status: 'ok', skipped: [] } });
    expect(scripted.recorded[0]).toMatchObject({ skipped: [] });
  });

  it('leaves skipped off the result of an operation without skips', async () => {
    const scripted = scriptedPool();
    const executor = skipExecutor(scripted.pool, {});
    const outcome = await executor.executeSynced('issue.plainSkippedFixture', {}, ME, ORIGIN);
    expect(outcome).toMatchObject({ kind: 'result', result: { status: 'ok' } });
    expect(scripted.recorded[0]).not.toHaveProperty('skipped');
  });

  it('never puts skipped on a rejected result', async () => {
    const scripted = scriptedPool();
    const executor = skipExecutor(scripted.pool, {
      issues: (ctx) => {
        ctx.skips.add(0, new SurfaceError('NOT_FOUND', 'x'));
        return Promise.reject(new SurfaceError('CONFLICT', 'The whole call failed.'));
      },
    });
    const outcome = await executor.executeSynced('issue.skipFixture', SENT, ME, ORIGIN);
    expect(outcome).toMatchObject({ kind: 'result', result: { status: 'error' } });
    expect(scripted.recorded[0]).not.toHaveProperty('skipped');
  });

  it('rejects a handler that returns its own skipped, recording no skipped', async () => {
    const executor = skipExecutor(scriptedPool().pool, {
      rogue: () => Promise.resolve({ done: [], skipped: [] }),
    });
    const outcome = await executor.executeSynced('issue.skipFixture', SENT, ME, ORIGIN);
    expect(outcome).toMatchObject({
      kind: 'result',
      result: { status: 'error', error: { code: 'INTERNAL' } },
    });
  });

  it('replays a seq with its stored skipped, unchanged, without running the handler again', async () => {
    const { executor, runs } = executorSkippingOne();
    const first = await executor.executeSynced('issue.skipFixture', SENT, ME, ORIGIN);
    const again = await executor.executeSynced('issue.skipFixture', SENT, ME, ORIGIN);
    expect(runs.count).toBe(1);
    expect(again).toMatchObject({ kind: 'result', replayed: true });
    if (first.kind !== 'result' || again.kind !== 'result') throw new Error('expected results');
    expect(again.result).toEqual(first.result);
    expect(mutationResultSchema.safeParse(again.result).success).toBe(true);
  });

  it('answers only the skips of the attempt that committed', async () => {
    let attempt = 0;
    const executor = skipExecutor(scriptedPool({ failCommits: 1 }).pool, {
      issues: (ctx) => {
        attempt += 1;
        ctx.skips.add(attempt === 1 ? 0 : 2, new SurfaceError('NOT_FOUND', `attempt ${attempt}`));
        return Promise.resolve({ done: [] });
      },
    });
    const outcome = await executor.executeSynced('issue.skipFixture', SENT, ME, ORIGIN);
    expect(attempt).toBe(2);
    expect(outcome).toMatchObject({
      kind: 'result',
      result: { skipped: [{ index: 2, message: 'attempt 2' }] },
    });
  });

  it('makes a rejected message with a NUL character storable', async () => {
    const scripted = scriptedPool();
    const nul = String.fromCharCode(0);
    const executor = skipExecutor(scripted.pool, {
      issues: () => Promise.reject(new SurfaceError('NOT_FOUND', `Status "a${nul}b" not found.`)),
    });
    await executor.executeSynced('issue.skipFixture', SENT, ME, ORIGIN);
    const stored = JSON.stringify(scripted.recorded[0]);
    expect(stored).not.toContain('\\u0000');
    expect(stored).toContain(`a${String.fromCharCode(0xfffd)}b`);
  });

  it('stores a rejected message over 240 bytes whole, replacing only NUL and a lone surrogate', async () => {
    const scripted = scriptedPool();
    const message = `${'é'.repeat(150)}${String.fromCharCode(0)}x\uD800y${'é'.repeat(150)}`;
    const executor = skipExecutor(scripted.pool, {
      issues: () => Promise.reject(new SurfaceError('CONFLICT', message)),
    });
    const outcome = await executor.executeSynced('issue.skipFixture', SENT, ME, ORIGIN);
    if (outcome.kind !== 'result' || outcome.result.status !== 'error') throw new Error('rejected');
    const expected = `${'é'.repeat(150)}\uFFFDx\uFFFDy${'é'.repeat(150)}`;
    expect(outcome.result.error.message).toBe(expected);
    expect(new TextEncoder().encode(expected).length).toBeGreaterThan(240);
    expect(mutationResultSchema.safeParse(scripted.recorded[0]).success).toBe(true);
  });

  it('gives results the codec accepts, stored and returned', async () => {
    const { executor, scripted } = executorSkippingOne();
    const outcome = await executor.executeSynced('issue.skipFixture', SENT, ME, ORIGIN);
    if (outcome.kind !== 'result') throw new Error('expected a result');
    expect(mutationResultSchema.safeParse(outcome.result).success).toBe(true);
    expect(mutationResultSchema.safeParse(scripted.recorded[0]).success).toBe(true);
  });
});
