// PLAN-032: the cycles-tick job drives `cycle.tick` per team until it reports no more work.
import { describe, expect, it } from 'vitest';
import { cyclesTick, TICKS_PER_TEAM } from '../src/jobs/cycles-tick.js';

type Answer = 'more' | 'done' | 'error' | 'throw';

function run(answers: Record<string, Answer[]>) {
  const calls: string[] = [];
  const executor = {
    execute: (name: string, input: unknown) => {
      expect(name).toBe('cycle.tick');
      const team = (input as { team: string }).team;
      calls.push(team);
      const answer = answers[team]?.shift() ?? 'more';
      if (answer === 'throw') return Promise.reject(new Error('pool closed'));
      return Promise.resolve(
        answer === 'error'
          ? { ok: false, error: { code: 'INTERNAL' } }
          : { ok: true, result: { more: answer === 'more' } },
      );
    },
  };
  const done = cyclesTick({
    teams: () => Promise.resolve(Object.keys(answers)),
    executor: executor as never,
    log: { warn: () => undefined },
  });
  return { calls, done };
}

describe('cycles-tick', () => {
  it('calls a team until it has no more work, then moves on', async () => {
    const { calls, done } = run({ a: ['more', 'more', 'done'], b: ['done'] });
    expect(await done).toEqual({ failed: 0 });
    expect(calls).toEqual(['a', 'a', 'a', 'b']);
  });

  it('goes on to the next team when one fails or throws', async () => {
    const { calls, done } = run({ a: ['error'], b: ['throw'], c: ['done'] });
    expect(await done).toEqual({ failed: 2 });
    expect(calls).toEqual(['a', 'b', 'c']);
  });

  it('stops at the per-team cap', async () => {
    const { calls, done } = run({ a: [] });
    await done;
    expect(calls).toHaveLength(TICKS_PER_TEAM);
  });
});
