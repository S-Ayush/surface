import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createRecorder,
  DWELL_MS,
  REPEAT_MS,
  type OpenedTarget,
} from '../src/features/recents/recorder.js';

const seen: OpenedTarget[] = [];
const make = () =>
  createRecorder({
    record: (target) => seen.push(target),
    now: () => Date.now(),
    after: (ms, run) => {
      const timer = setTimeout(run, ms);
      return () => {
        clearTimeout(timer);
      };
    },
  });

describe('recents recorder', () => {
  beforeEach(() => {
    seen.length = 0;
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('records a page that stays open for a second', () => {
    make().opened({ issue: 'a' });
    vi.advanceTimersByTime(DWELL_MS - 1);
    expect(seen).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual([{ issue: 'a' }]);
  });

  it('records nothing for a page left sooner', () => {
    const recorder = make();
    const leave = recorder.opened({ issue: 'a' });
    vi.advanceTimersByTime(DWELL_MS / 2);
    leave();
    recorder.opened({ issue: 'b' });
    vi.advanceTimersByTime(DWELL_MS);
    expect(seen).toEqual([{ issue: 'b' }]);
  });

  it('records one target at most once per ten seconds', () => {
    const recorder = make();
    recorder.opened({ user: 'u' });
    vi.advanceTimersByTime(DWELL_MS);
    recorder.opened({ user: 'u' });
    vi.advanceTimersByTime(DWELL_MS);
    expect(seen).toEqual([{ user: 'u' }]);
    vi.advanceTimersByTime(REPEAT_MS);
    recorder.opened({ user: 'u' });
    vi.advanceTimersByTime(DWELL_MS);
    expect(seen).toEqual([{ user: 'u' }, { user: 'u' }]);
  });
});
