/**
 * The nine orderings of a view (SPEC-020 §3.4, §4.2). Pure. Every ordering is total: its last key is
 * the issue id in byte order, so equal values never swap between renders (SPEC-012 AC-4, extended).
 *
 * - Missing values (no assignee, due date or estimate, and No priority) stay last in both directions.
 * - `reversed` flips the primary key only, and Manual ignores it.
 * - Text is compared as bytes (`compareBytes`), never by the browser's language. "Case-insensitive"
 *   means `toLowerCase()` first (locale-independent), then bytes, then the raw text.
 */
import { compareBytes, compareIssuesInGroup, type OrderableIssue } from './issue-order.js';
import { STATUS_CATEGORIES, type StatusCategory } from './status-category.js';
import type { ViewState } from './view-state.js';

export type IssueOrdering = ViewState['ordering'];

/** What the orderings read of an issue. */
export interface ComparableIssue extends OrderableIssue {
  readonly id: string;
  readonly title: string;
  readonly statusId: string;
  readonly assigneeId: string | null;
  readonly estimate: number | null;
  /** A day, `YYYY-MM-DD`. */
  readonly dueDate: string | null;
  /** The global manual order: a fractional key, compared in byte order (SPEC-011 §4.5). */
  readonly sortOrder: string;
  readonly createdAt: string;
}

/** What the orderings read of the lookups; a lookup row that is missing sorts as a missing value. */
export interface OrderLookups {
  readonly statuses: readonly {
    readonly id: string;
    readonly category: StatusCategory;
    readonly position: string;
  }[];
  readonly users: readonly { readonly id: string; readonly displayName: string }[];
}

/** Started, Unstarted, Backlog, then Completed and Canceled (SPEC-020 §3.4). */
const STATUS_ORDER: readonly StatusCategory[] = [
  'started',
  'unstarted',
  'backlog',
  'triage',
  'completed',
  'canceled',
  'duplicate',
];

/** Plan choice: M2 has no Triage or Duplicate statuses, so they sit by their place in the flow. */
export function statusOrderRank(category: StatusCategory): number {
  const rank = STATUS_ORDER.indexOf(category);
  return rank < 0 ? STATUS_CATEGORIES.length : rank;
}

/** The text an ordering compares: lower case, locale-independent. */
export const foldText = (text: string): string => text.toLowerCase();

/** Fold, then bytes, then the raw text, so two names that differ only by case never tie. */
export function compareFolded(a: string, b: string): number {
  return compareBytes(foldText(a), foldText(b)) || compareBytes(a, b);
}

/** Manual order: `sortOrder`, then id (SPEC-011 §4.5). Total for distinct ids. */
export function compareManual(
  a: { readonly sortOrder: string; readonly id: string },
  b: { readonly sortOrder: string; readonly id: string },
): number {
  return compareBytes(a.sortOrder, b.sortOrder) || compareBytes(a.id, b.id);
}

/** `Date.parse` truncates to milliseconds; sub-millisecond ties fall through to manual order. */
const instantOf = (iso: string): number => {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
};

type Comparator<I> = (a: I, b: I) => number;

/**
 * A comparator on one key, where `undefined` is a missing value: it sorts after every present
 * value whether or not the order is reversed, and two missing values tie.
 */
function onKey<I, K>(
  get: (issue: I) => K | undefined,
  compare: (a: K, b: K) => number,
  reversed: boolean,
): Comparator<I> {
  return (a, b) => {
    const x = get(a);
    const y = get(b);
    if (x === undefined) return y === undefined ? 0 : 1;
    if (y === undefined) return -1;
    const order = compare(x, y);
    return reversed ? -order : order;
  };
}

/** Plan choice: a priority outside 1 to 4 (No priority) is a missing value, last both ways. */
const priorityOf = (issue: OrderableIssue): number | undefined =>
  issue.priority >= 1 && issue.priority <= 4 ? issue.priority : undefined;

const byNumber = (a: number, b: number): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The comparator of `ordering` over `lookups` (SPEC-020 §4.2). Build it once per render: it holds a
 * cache of lower-cased text, so a sort of n issues folds each title once.
 */
export function compareIssues<I extends ComparableIssue>(
  ordering: IssueOrdering,
  lookups: OrderLookups,
): Comparator<I> {
  const statusById = new Map(lookups.statuses.map((status) => [status.id, status]));
  const nameById = new Map(lookups.users.map((user) => [user.id, user.displayName]));
  const folds = new Map<string, string>();
  const fold = (text: string): string => {
    let folded = folds.get(text);
    if (folded === undefined) {
      folded = foldText(text);
      folds.set(text, folded);
    }
    return folded;
  };
  const compareText = (a: string, b: string): number =>
    compareBytes(fold(a), fold(b)) || compareBytes(a, b);
  const { field, reversed } = ordering;

  const primary = ((): Comparator<I> => {
    switch (field) {
      case 'manual':
        return () => 0;
      case 'title':
        return (a, b) => {
          const order = compareText(a.title, b.title);
          return reversed ? -order : order;
        };
      case 'status':
        return onKey(
          (issue: I) => statusById.get(issue.statusId),
          (a, b) =>
            statusOrderRank(a.category) - statusOrderRank(b.category) ||
            compareBytes(a.position, b.position),
          reversed,
        );
      case 'assignee':
        return onKey(
          (issue: I) => (issue.assigneeId === null ? undefined : nameById.get(issue.assigneeId)),
          compareText,
          reversed,
        );
      case 'priority':
        return onKey(priorityOf, byNumber, reversed);
      case 'createdAt':
        return onKey(
          (issue: I) => instantOf(issue.createdAt),
          (a, b) => b - a,
          reversed,
        );
      case 'updatedAt':
        return onKey(
          (issue: I) => instantOf(issue.updatedAt),
          (a, b) => b - a,
          reversed,
        );
      case 'dueDate':
        return onKey((issue: I) => issue.dueDate ?? undefined, compareBytes, reversed);
      case 'estimate':
        return onKey(
          (issue: I) =>
            issue.estimate !== null && Number.isFinite(issue.estimate) ? issue.estimate : undefined,
          (a, b) => b - a,
          reversed,
        );
    }
  })();

  if (field === 'manual') return compareManual;
  if (field === 'priority') {
    // SPEC-012 D17: ties by updatedAt newest first, then number highest first, then id (Q5).
    return (a, b) => primary(a, b) || compareIssuesInGroup(a, b) || compareBytes(a.id, b.id);
  }
  return (a, b) => primary(a, b) || compareManual(a, b);
}
