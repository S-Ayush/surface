// `skipped` in API answers (PLAN-022 S5, SPEC-022 §6.2 item 4, AC-12): the real executor with fake
// handlers over a scripted connection. Not run yet (tests are paused for M2).
import { describe, expect, it } from 'vitest';
import type { HandlerContext } from '../src/executor/context.js';
import { SurfaceError } from '../src/executor/errors.js';
import { handler, type HandlerReturn } from '../src/executor/context.js';
import { attachSkipped, restoreSkipped } from '../src/executor/skipped.js';
import { plainSkipped, ME, scriptedPool, skipExecutor, type bulkIssues } from './skip-fixtures.js';

const SENT = { issues: ['ENG-1', ' eng-2 ', 'ENG-3'] };
const SKIPPED = [
  {
    index: 1,
    issue: ' eng-2 ',
    code: 'NOT_FOUND',
    message: 'Issue " eng-2 " not found. Use an issue identifier like ENG-123, or an issue id.',
  },
];

/** Skips element 1; counts how often the handler ran. */
function skippingHandlers() {
  const runs = { count: 0 };
  return {
    runs,
    handlers: {
      issues: (ctx: HandlerContext) => {
        runs.count += 1;
        ctx.skips.add(
          1,
          new SurfaceError(
            'NOT_FOUND',
            'Issue " eng-2 " not found. Use an issue identifier like ENG-123, or an issue id.',
          ),
        );
        return Promise.resolve({ done: ['ENG-1', 'ENG-3'], note: 'n' });
      },
    },
  };
}

describe('skipped in an API answer', () => {
  it('has the whole list with the reference as sent, whether fields is absent, names it or names others', async () => {
    const { handlers } = skippingHandlers();
    const executor = skipExecutor(scriptedPool().pool, handlers);
    for (const fields of [undefined, ['skipped'], ['done'], ['done', 'skipped'], ['note']]) {
      const answer = await executor.execute('issue.skipFixture', SENT, ME, {
        ...(fields ? { fields } : {}),
      });
      expect(answer).toMatchObject({ ok: true });
      if (!answer.ok) continue;
      expect(answer.result).toMatchObject({ skipped: SKIPPED });
    }
  });

  it('is [] when nothing was skipped', async () => {
    const executor = skipExecutor(scriptedPool().pool, {
      issues: () => Promise.resolve({ done: ['ENG-1', ' eng-2 ', 'ENG-3'] }),
    });
    const answer = await executor.execute('issue.skipFixture', SENT, ME, { fields: ['done'] });
    expect(answer).toMatchObject({ ok: true, result: { skipped: [] } });
  });

  it('comes after fields: the other fields are cut and skipped stays whole', async () => {
    const { handlers } = skippingHandlers();
    const executor = skipExecutor(scriptedPool().pool, handlers);
    const answer = await executor.execute('issue.skipFixture', SENT, ME, { fields: ['done'] });
    expect(answer).toEqual({
      ok: true,
      result: { done: ['ENG-1', 'ENG-3'], skipped: SKIPPED },
    });
  });

  it('passes the output check of an operation whose schema requires skipped', async () => {
    const { handlers } = skippingHandlers();
    const answer = await skipExecutor(scriptedPool().pool, handlers).execute(
      'issue.skipFixture',
      SENT,
      ME,
    );
    expect(answer.ok).toBe(true);
  });

  it('works for the updates form, echoing the issue field as sent', async () => {
    const executor = skipExecutor(scriptedPool().pool, {
      updates: (ctx) => {
        ctx.skips.add(0, new SurfaceError('CONFLICT', 'ENG-1 was deleted.'), ['status']);
        return Promise.resolve({ updated: [] });
      },
    });
    const answer = await executor.execute(
      'issue.skipUpdatesFixture',
      { updates: [{ issue: 'ENG-1' }] },
      ME,
    );
    expect(answer).toMatchObject({
      ok: true,
      result: {
        skipped: [
          {
            index: 0,
            issue: 'ENG-1',
            code: 'CONFLICT',
            message: 'ENG-1 was deleted.',
            path: ['status'],
          },
        ],
      },
    });
  });

  it('is INTERNAL when the handler returns its own skipped', async () => {
    const executor = skipExecutor(scriptedPool().pool, {
      rogue: () => Promise.resolve({ done: [], skipped: [] }),
    });
    const answer = await executor.execute('issue.skipFixture', SENT, ME);
    expect(answer).toMatchObject({ ok: false, error: { code: 'INTERNAL' } });
  });

  it('is INTERNAL when the list names an index outside the input', async () => {
    const executor = skipExecutor(scriptedPool().pool, {
      issues: (ctx) => {
        ctx.skips.add(9, new SurfaceError('NOT_FOUND', 'x'));
        return Promise.resolve({ done: [] });
      },
    });
    const answer = await executor.execute('issue.skipFixture', SENT, ME);
    expect(answer).toMatchObject({ ok: false, error: { code: 'INTERNAL' } });
  });

  it('is INTERNAL when an operation without skips reports a skip, and says nothing of it', async () => {
    const executor = skipExecutor(scriptedPool().pool, {
      plain: (ctx) => {
        ctx.skips.add(0, new SurfaceError('NOT_FOUND', 'Issue "SEC-1" is private.'));
        return Promise.resolve({ skipped: 7, other: 'x' });
      },
    });
    const answer = await executor.execute('issue.plainSkippedFixture', {}, ME);
    expect(answer).toMatchObject({ ok: false, error: { code: 'INTERNAL' } });
    expect(JSON.stringify(answer)).not.toContain('SEC-1');
  });

  it('leaves an operation without skips alone, even with its own output field called skipped', async () => {
    const executor = skipExecutor(scriptedPool().pool, {});
    expect(await executor.execute('issue.plainSkippedFixture', {}, ME)).toEqual({
      ok: true,
      result: { skipped: 7, other: 'x' },
    });
    // `fields` drops it as it drops any field: nothing restores it.
    expect(
      await executor.execute('issue.plainSkippedFixture', {}, ME, { fields: ['other'] }),
    ).toEqual({ ok: true, result: { other: 'x' } });
  });
});

describe('skipped in a clientMutationId replay', () => {
  it('stores the whole list and replays it without running the handler, with the same or other fields', async () => {
    const { handlers, runs } = skippingHandlers();
    const scripted = scriptedPool();
    const executor = skipExecutor(scripted.pool, handlers);
    const first = await executor.execute('issue.skipFixture', SENT, ME, {
      clientMutationId: 'cmid-1',
      fields: ['done'],
    });
    expect(first).toMatchObject({ ok: true, result: { skipped: SKIPPED } });
    // The stored output holds the whole list and the fields the first call did not ask for.
    expect(scripted.idempotencyStored[0]).toMatchObject({
      done: ['ENG-1', 'ENG-3'],
      note: 'n',
      skipped: SKIPPED,
    });
    expect(runs.count).toBe(1);

    for (const fields of [['done'], ['skipped'], ['note'], undefined]) {
      const replay = await executor.execute('issue.skipFixture', SENT, ME, {
        clientMutationId: 'cmid-1',
        ...(fields ? { fields } : {}),
      });
      expect(replay).toMatchObject({ ok: true, replayed: true, result: { skipped: SKIPPED } });
    }
    expect(runs.count).toBe(1);
  });
});

describe('every transaction attempt starts with an empty skip list', () => {
  it('answers only the skips of the attempt that committed', async () => {
    let attempt = 0;
    const executor = skipExecutor(scriptedPool({ failCommits: 1 }).pool, {
      issues: (ctx) => {
        attempt += 1;
        // Attempt 1 skips element 0, then its commit fails; attempt 2 skips element 2 only.
        ctx.skips.add(attempt === 1 ? 0 : 2, new SurfaceError('NOT_FOUND', `attempt ${attempt}`));
        return Promise.resolve({ done: [] });
      },
    });
    const answer = await executor.execute('issue.skipFixture', SENT, ME);
    expect(attempt).toBe(2);
    expect(answer).toMatchObject({
      ok: true,
      result: { skipped: [{ index: 2, issue: 'ENG-3', message: 'attempt 2' }] },
    });
  });
});

describe('attachSkipped and restoreSkipped', () => {
  it('attachSkipped adds the list to the raw return and refuses a return with its own', () => {
    expect(attachSkipped('op', { done: [] }, [])).toEqual({ done: [], skipped: [] });
    expect(() => attachSkipped('op', { skipped: [] }, [])).toThrow(/its own skipped/);
    expect(() => attachSkipped('op', 'not an object', [])).toThrow(/object/);
  });

  it('restoreSkipped copies skipped from the full output into the shaped answer', () => {
    expect(restoreSkipped({ done: [] }, { done: [], note: 'n', skipped: [{ index: 0 }] })).toEqual({
      done: [],
      skipped: [{ index: 0 }],
    });
  });

  it('restoreSkipped gives an answer with no result no skipped and no []', () => {
    expect(restoreSkipped(undefined, { skipped: [{ index: 0 }] })).toBeUndefined();
    expect(restoreSkipped(null, { skipped: [] })).toBeNull();
  });

  it('restoreSkipped adds nothing when the full output has none', () => {
    expect(restoreSkipped({ done: [] }, { done: [] })).toEqual({ done: [] });
  });
});

describe('what a handler may return', () => {
  it('can not include skipped for an operation with skips (a type error), but may for one without', () => {
    const returns: HandlerReturn<typeof bulkIssues> = {
      done: [],
      // @ts-expect-error `skipped` is the executor's: report skips with ctx.skips.add
      skipped: [],
    };
    expect(returns.done).toEqual([]);
    expect(handler(plainSkipped, () => Promise.resolve({ skipped: 1, other: 'x' }))).toBeDefined();
  });
});
