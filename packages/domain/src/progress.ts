/**
 * Progress maths shared by cycles (SPEC-032 §4.5) and projects (SPEC-033 §5.3). Pure: the server
 * reads the issues the actor may see and passes them in; nothing here is stored except a cycle's
 * snapshot, which holds these numbers only.
 *
 * Triage, Canceled and Duplicate issues are out of scope. `started` counts issues in a Started status
 * only, `completed` those in a Completed one; both are parts of `scope`.
 */
import type { StatusCategory } from './status-category.js';
import type { EstimateScale } from './workspace.js';

export interface EstimateWeighting {
  readonly estimateScale: EstimateScale;
  readonly estimateCountUnestimatedAsOne: boolean;
}

/** An issue's points: its estimate; 1 with estimates off; unestimated by the team's setting. */
export function issuePoints(estimate: number | null, team: EstimateWeighting): number {
  if (team.estimateScale === 'off') return 1;
  if (estimate === null) return team.estimateCountUnestimatedAsOne ? 1 : 0;
  return estimate;
}

export interface ProgressAmount {
  readonly count: number;
  readonly points: number;
}

export interface ProgressTotals {
  readonly scope: ProgressAmount;
  readonly started: ProgressAmount;
  readonly completed: ProgressAmount;
}

export interface ProgressIssue {
  readonly category: StatusCategory;
  /** From `issuePoints` with the issue's own team. */
  readonly points: number;
}

const add = (a: ProgressAmount, points: number): ProgressAmount => ({
  count: a.count + 1,
  points: a.points + points,
});

const NONE: ProgressAmount = Object.freeze({ count: 0, points: 0 });

export const EMPTY_PROGRESS: ProgressTotals = Object.freeze({
  scope: NONE,
  started: NONE,
  completed: NONE,
});

export function progressTotals(issues: Iterable<ProgressIssue>): ProgressTotals {
  let { scope, started, completed } = EMPTY_PROGRESS;
  for (const { category, points } of issues) {
    // Triage issues are not yet accepted, so they are no part of a plan (SPEC-042 §4.6).
    if (category === 'canceled' || category === 'duplicate' || category === 'triage') continue;
    scope = add(scope, points);
    if (category === 'started') started = add(started, points);
    if (category === 'completed') completed = add(completed, points);
  }
  return { scope, started, completed };
}

/** Completed share of scope by points, 0 to 1; 0 when the scope has no points. */
export function completionRatio(totals: ProgressTotals): number {
  return totals.scope.points === 0 ? 0 : totals.completed.points / totals.scope.points;
}

/**
 * One issue's stay in a cycle or a project, as instants in epoch milliseconds: what a graph is
 * derived from (issue timestamps and history). An issue that left and came back is two spans.
 */
export interface ProgressSpan {
  readonly points: number;
  readonly addedAt: number;
  /** When it left the scope; null while it is still in. */
  readonly removedAt: number | null;
  readonly startedAt: number | null;
  readonly completedAt: number | null;
  /** When it was canceled or marked a duplicate: it leaves the scope then. */
  readonly canceledAt: number | null;
}

export interface ProgressPoint {
  /** The instant the totals hold at, epoch milliseconds. */
  readonly at: number;
  readonly totals: ProgressTotals;
}

function categoryAt(span: ProgressSpan, at: number): StatusCategory | undefined {
  if (at < span.addedAt || (span.removedAt !== null && at >= span.removedAt)) return undefined;
  if (span.canceledAt !== null && at >= span.canceledAt) return 'canceled';
  if (span.completedAt !== null && at >= span.completedAt) return 'completed';
  if (span.startedAt !== null && at >= span.startedAt) return 'started';
  return 'unstarted';
}

/** The totals at each of `instants` (a cycle's days, a project's weeks), in the order given. */
export function progressSeries(
  spans: readonly ProgressSpan[],
  instants: readonly number[],
): ProgressPoint[] {
  return instants.map((at) => {
    const issues: ProgressIssue[] = [];
    for (const span of spans) {
      const category = categoryAt(span, at);
      if (category !== undefined) issues.push({ category, points: span.points });
    }
    return { at, totals: progressTotals(issues) };
  });
}
