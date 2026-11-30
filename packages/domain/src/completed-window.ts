/**
 * The "Completed issues" window of a view (SPEC-020 §3.9, §4.2; SPEC-021 §4.6): which closed issues
 * a view still shows. It applies only to issues in the Completed and Canceled categories; every
 * other issue is always inside. The bound is strict (`at > now - window`) so the client's
 * `completedWindowIncludes` and the filter a view sends to the server agree to the millisecond.
 */
import type { Filter } from './filter/index.js';
import { parseInstant } from './filter/index.js';

export const COMPLETED_WINDOWS = ['all', 'pastDay', 'pastWeek', 'pastMonth', 'none'] as const;
export type CompletedWindow = (typeof COMPLETED_WINDOWS)[number];

const HOUR_MS = 60 * 60 * 1000;

/** The span of each window that has one: 24 hours, 7 days, 30 days (SPEC-020 §3.9). */
export const COMPLETED_WINDOW_MS = {
  pastDay: 24 * HOUR_MS,
  pastWeek: 7 * 24 * HOUR_MS,
  pastMonth: 30 * 24 * HOUR_MS,
} as const;

/** What the window reads of an issue: its status category and the two closing instants (ISO). */
export interface CompletedWindowIssue {
  readonly statusCategory: string | null | undefined;
  readonly completedAt: string | null | undefined;
  readonly canceledAt: string | null | undefined;
}

const isClosedForWindow = (category: string | null | undefined): boolean =>
  category === 'completed' || category === 'canceled';

/** An instant as epoch milliseconds, read as the filter engine reads it; undefined when absent. */
function instantOf(text: string | null | undefined): number | undefined {
  return typeof text === 'string' ? parseInstant(text) : undefined;
}

/**
 * Whether `issue` shows under `window` at `now` (epoch milliseconds). A Completed or Canceled
 * issue with neither date is outside every window except All.
 */
export function completedWindowIncludes(
  issue: CompletedWindowIssue,
  window: CompletedWindow,
  now: number,
): boolean {
  if (!isClosedForWindow(issue.statusCategory)) return true;
  if (window === 'all') return true;
  if (window === 'none') return false;
  const from = now - COMPLETED_WINDOW_MS[window];
  const completed = instantOf(issue.completedAt);
  const canceled = instantOf(issue.canceledAt);
  return (
    (completed !== undefined && completed > from) || (canceled !== undefined && canceled > from)
  );
}

const notClosed: Filter = {
  and: [
    { field: 'status.category', op: 'neq', value: 'completed' },
    { field: 'status.category', op: 'neq', value: 'canceled' },
  ],
};

/**
 * The window as a Filter with absolute instants (SPEC-021 §4.6), for a view's server part; null
 * for All (nothing to add). It is sent as a `scope` and never stored in a saved filter.
 */
export function completedWindowFilter(window: CompletedWindow, now: number): Filter | null {
  if (window === 'all') return null;
  if (window === 'none') return notClosed;
  const from = new Date(now - COMPLETED_WINDOW_MS[window]).toISOString();
  return {
    or: [
      notClosed,
      { field: 'completedAt', op: 'gt', value: from },
      { field: 'canceledAt', op: 'gt', value: from },
    ],
  };
}
