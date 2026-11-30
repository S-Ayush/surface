// PLAN-020 S1, SPEC-020 AC-2 and SPEC-021 AC-41: for a fixed `now`, `completedWindowFilter` run by
// the client's filter evaluator keeps exactly the issues `completedWindowIncludes` keeps, with
// dates at T, T ± 1 ms and null, in every category.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  COMPLETED_WINDOW_MS,
  COMPLETED_WINDOWS,
  completedWindowFilter,
  completedWindowIncludes,
} from './completed-window.js';
import { filterIssues, type IssueFilterRow } from './issue-filter.js';
import { STATUS_CATEGORIES } from './status-category.js';

const NOW = Date.parse('2026-11-30T12:00:00.000Z');
const CTX = { now: NOW, timeZone: 'UTC', me: null };

interface Row extends IssueFilterRow {
  readonly id: string;
  readonly category: string;
}

const row = (
  id: string,
  category: string,
  completedAt: string | null,
  canceledAt: string | null,
): Row => ({
  id,
  category,
  statusId: category,
  teamId: null,
  number: 1,
  title: id,
  priority: 0,
  assigneeId: null,
  creatorId: null,
  labelIds: [],
  estimate: null,
  dueDate: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  startedAt: null,
  completedAt,
  canceledAt,
  archivedAt: null,
});

const windowName = fc.constantFrom(...COMPLETED_WINDOWS);
const edgeOffsets = [-1, 0, 1] as const;

/** A date near the edge of a window, anywhere from a month ahead to two months back, or missing. */
const date = (window: (typeof COMPLETED_WINDOWS)[number]): fc.Arbitrary<string | null> => {
  const span =
    window === 'pastDay' || window === 'pastWeek' || window === 'pastMonth'
      ? COMPLETED_WINDOW_MS[window]
      : COMPLETED_WINDOW_MS.pastWeek;
  return fc.oneof(
    fc.constant(null),
    fc.constantFrom(...edgeOffsets).map((d) => new Date(NOW - span + d).toISOString()),
    fc
      .integer({ min: -30 * 24 * 3_600_000, max: 60 * 24 * 3_600_000 })
      .map((ago) => new Date(NOW - ago).toISOString()),
  );
};

describe('completedWindowFilter against completedWindowIncludes (properties)', () => {
  it('select the same rows for every window and category', () => {
    fc.assert(
      fc.property(
        windowName.chain((window) =>
          fc.tuple(
            fc.constant(window),
            fc.array(fc.tuple(fc.constantFrom(...STATUS_CATEGORIES), date(window), date(window)), {
              maxLength: 25,
            }),
          ),
        ),
        ([window, specs]) => {
          const rows = specs.map(([category, completedAt, canceledAt], i) =>
            row(`i${i}`, category, completedAt, canceledAt),
          );
          const filter = completedWindowFilter(window, NOW);
          const byFilter =
            filter === null ? rows : filterIssues(rows, filter, CTX, (statusId) => statusId);
          const byFunction = rows.filter((r) =>
            completedWindowIncludes(
              {
                statusCategory: r.category,
                completedAt: r.completedAt as string | null,
                canceledAt: r.canceledAt as string | null,
              },
              window,
              NOW,
            ),
          );
          expect(byFilter.map((r) => r.id)).toEqual(byFunction.map((r) => r.id));
        },
      ),
      propertyParameters({ seed: 20_021, numRuns: 500 }),
    );
  });
});
