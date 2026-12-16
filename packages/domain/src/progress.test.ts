// SPEC-032 §4.5, SPEC-033 §5.3: points, totals and the series behind both graphs.
import { describe, expect, it } from 'vitest';
import {
  EMPTY_PROGRESS,
  completionRatio,
  issuePoints,
  progressSeries,
  progressTotals,
  type ProgressSpan,
} from './progress.js';

describe('issuePoints', () => {
  const team = { estimateScale: 'fibonacci', estimateCountUnestimatedAsOne: true } as const;

  it.each([
    [5, team, 5],
    [0, team, 0],
    [null, team, 1],
    [null, { ...team, estimateCountUnestimatedAsOne: false }, 0],
    [8, { ...team, estimateScale: 'off' as const }, 1],
  ])('%s is %i', (estimate, settings, points) => {
    expect(issuePoints(estimate, settings)).toBe(points);
  });
});

describe('progressTotals', () => {
  it('counts scope, started and completed, and leaves Canceled and Duplicate out', () => {
    expect(
      progressTotals([
        { category: 'backlog', points: 1 },
        { category: 'unstarted', points: 2 },
        { category: 'started', points: 3 },
        { category: 'completed', points: 5 },
        { category: 'canceled', points: 8 },
        { category: 'duplicate', points: 13 },
      ]),
    ).toEqual({
      scope: { count: 4, points: 11 },
      started: { count: 1, points: 3 },
      completed: { count: 1, points: 5 },
    });
  });

  it('is empty for no issues', () => {
    expect(progressTotals([])).toEqual(EMPTY_PROGRESS);
    expect(completionRatio(EMPTY_PROGRESS)).toBe(0);
  });
});

describe('progressSeries', () => {
  const span: ProgressSpan = {
    points: 3,
    addedAt: 10,
    removedAt: null,
    startedAt: 20,
    completedAt: 30,
    canceledAt: null,
  };
  const at = (spans: ProgressSpan[], instant: number) =>
    progressSeries(spans, [instant])[0]?.totals;

  it.each([
    [5, 0, 0, 0],
    [10, 3, 0, 0],
    [20, 3, 3, 0],
    [30, 3, 0, 3],
  ])('at %i has scope %i, started %i, completed %i', (instant, scope, started, completed) => {
    const totals = at([span], instant);
    expect([totals?.scope.points, totals?.started.points, totals?.completed.points]).toEqual([
      scope,
      started,
      completed,
    ]);
  });

  it('drops an issue from the instant it leaves or is canceled', () => {
    expect(at([{ ...span, removedAt: 25 }], 25)?.scope.count).toBe(0);
    expect(at([{ ...span, completedAt: null, canceledAt: 25 }], 25)?.scope.count).toBe(0);
  });
});
