// PLAN-023 S1, S2 (AC-34). NOT RUN (M2 test pause).
import { describe, expect, it } from 'vitest';
import { syncedRateOutcome } from '../src/executor/execute.js';
import { SurfaceError } from '../src/executor/errors.js';

const limited = new SurfaceError('RATE_LIMITED', 'Too many requests.');

describe('syncedRateOutcome', () => {
  it('records a refusal of the recent bucket, so the queue goes on', () => {
    expect(syncedRateOutcome({ rateBucket: 'recent' }, limited)).toBe(true);
  });
  it('records no refusal of any other bucket', () => {
    expect(syncedRateOutcome({}, limited)).toBe(false);
    expect(syncedRateOutcome(undefined, limited)).toBe(false);
  });
  it('is only about rate limits', () => {
    expect(syncedRateOutcome({ rateBucket: 'recent' }, new Error('boom'))).toBe(false);
  });
});
