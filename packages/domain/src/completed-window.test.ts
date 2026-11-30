// PLAN-020 S1, SPEC-020 AC-2 (completed window part), SPEC-021 AC-41: strict boundary, closed
// issues without a date are outside, other issues are always inside, and the filter agrees.
import { describe, expect, it } from 'vitest';
import {
  COMPLETED_WINDOW_MS,
  completedWindowFilter,
  completedWindowIncludes,
  type CompletedWindowIssue,
} from './completed-window.js';

const NOW = Date.parse('2026-11-30T12:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();
const done = (
  completedAt: string | null,
  canceledAt: string | null = null,
): CompletedWindowIssue => ({
  statusCategory: 'completed',
  completedAt,
  canceledAt,
});

describe('completedWindowIncludes (AC-2)', () => {
  it('uses 24 hours, 7 days and 30 days', () => {
    expect(COMPLETED_WINDOW_MS).toEqual({
      pastDay: 86_400_000,
      pastWeek: 604_800_000,
      pastMonth: 2_592_000_000,
    });
  });

  it('shows everything under All and no closed issue under None', () => {
    expect(
      completedWindowIncludes(done(iso(NOW - 10 * COMPLETED_WINDOW_MS.pastMonth)), 'all', NOW),
    ).toBe(true);
    expect(completedWindowIncludes(done(null), 'all', NOW)).toBe(true);
    expect(completedWindowIncludes(done(iso(NOW)), 'none', NOW)).toBe(false);
  });

  it('is strict at the boundary: exactly now minus the window is outside', () => {
    for (const window of ['pastDay', 'pastWeek', 'pastMonth'] as const) {
      const edge = NOW - COMPLETED_WINDOW_MS[window];
      expect(completedWindowIncludes(done(iso(edge)), window, NOW)).toBe(false);
      expect(completedWindowIncludes(done(iso(edge + 1)), window, NOW)).toBe(true);
      expect(completedWindowIncludes(done(iso(edge - 1)), window, NOW)).toBe(false);
    }
  });

  it('reads canceledAt for a canceled issue, and either date counts', () => {
    const edge = NOW - COMPLETED_WINDOW_MS.pastDay;
    const canceled = { statusCategory: 'canceled', completedAt: null, canceledAt: iso(edge + 1) };
    expect(completedWindowIncludes(canceled, 'pastDay', NOW)).toBe(true);
    expect(completedWindowIncludes({ ...canceled, canceledAt: iso(edge) }, 'pastDay', NOW)).toBe(
      false,
    );
    expect(completedWindowIncludes(done(iso(edge), iso(edge + 1)), 'pastDay', NOW)).toBe(true);
  });

  it('puts a closed issue with no date, or an unreadable one, outside every window but All', () => {
    for (const window of ['pastDay', 'pastWeek', 'pastMonth', 'none'] as const) {
      expect(completedWindowIncludes(done(null), window, NOW)).toBe(false);
      expect(completedWindowIncludes(done('yesterday'), window, NOW)).toBe(false);
    }
  });

  it('always shows an issue in another category, even with an old completedAt', () => {
    for (const statusCategory of [
      'backlog',
      'unstarted',
      'started',
      'duplicate',
      null,
      undefined,
    ]) {
      for (const window of ['all', 'pastDay', 'pastWeek', 'pastMonth', 'none'] as const) {
        const issue = { statusCategory, completedAt: iso(NOW - 1e10), canceledAt: null };
        expect(completedWindowIncludes(issue, window, NOW)).toBe(true);
      }
    }
  });
});

describe('completedWindowFilter (SPEC-021 §4.6)', () => {
  const notClosed = {
    and: [
      { field: 'status.category', op: 'neq', value: 'completed' },
      { field: 'status.category', op: 'neq', value: 'canceled' },
    ],
  };

  it('is nothing for All', () => {
    expect(completedWindowFilter('all', NOW)).toBeNull();
  });

  it('keeps only the issues that are not Completed or Canceled for None', () => {
    expect(completedWindowFilter('none', NOW)).toEqual(notClosed);
  });

  it('adds both closing dates after T for a window, with T an ISO instant', () => {
    expect(completedWindowFilter('pastWeek', NOW)).toEqual({
      or: [
        notClosed,
        { field: 'completedAt', op: 'gt', value: '2026-11-23T12:00:00.000Z' },
        { field: 'canceledAt', op: 'gt', value: '2026-11-23T12:00:00.000Z' },
      ],
    });
    expect(completedWindowFilter('pastDay', NOW)).toMatchObject({
      or: [notClosed, { value: '2026-11-29T12:00:00.000Z' }, { value: '2026-11-29T12:00:00.000Z' }],
    });
  });
});
