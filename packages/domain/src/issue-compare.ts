/**
 * The nine orderings of a view (SPEC-020 §3.4, §4.2). Pure. Every ordering is total: its last key is
 * the issue id, so equal values never swap between renders (SPEC-012 AC-4, extended).
 *
 * - Missing values (no assignee, due date or estimate) stay last in both directions.
 * - `reversed` flips the primary key only, and Manual ignores it.
 *
 * One rule is **open** (PLAN-020 S2 "As built"): where No priority goes when Priority is reversed.
 * It lives in `priorityOf`, so changing it is a small edit.
 */
import { compareIssuesInGroup, type OrderableIssue } from './issue-order.js';
import type { StatusCategory } from './status-category.js';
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
  /** The global manual order: a fractional key (SPEC-011 §4.5). */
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

/** Code-unit order, as M1's `statusGroups` compares: for ids, keys, positions and status names. */
export const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * One shared collator for what people read: titles and the names of assignees, labels and label
 * groups. English rules, never the browser's language (the app's other sorts use
 * `localeCompare(…, 'en')`); `base` sensitivity ignores case and accents, so "Émile" sorts between
 * "Ed" and "Frank". Plan choice, following SPEC-020 §3.3 "alphabetical" and §3.4 "A to Z,
 * case-insensitive". Created once: a sort calls it thousands of times.
 */
const NAME_COLLATOR = new Intl.Collator('en', { sensitivity: 'base' });

/**
 * Human text order, always definite: when the collator calls two names equal (they differ only by
 * case, accents or Unicode form), the exact text decides. Callers add the next rule of the spec
 * after it (manual order for issues, the group key for groups).
 */
export const compareNames = (a: string, b: string): number =>
  NAME_COLLATOR.compare(a, b) || compareText(a, b);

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

/** Plan choice: M2 has no Triage or Duplicate statuses; they sit by their place in the flow. */
const statusOrderRank = (category: StatusCategory): number => STATUS_ORDER.indexOf(category);

/** Manual order: `sortOrder`, then id (SPEC-011 §4.5). Total for distinct ids. */
const compareManual = (
  a: { readonly sortOrder: string; readonly id: string },
  b: { readonly sortOrder: string; readonly id: string },
): number => compareText(a.sortOrder, b.sortOrder) || compareText(a.id, b.id);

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

/**
 * OPEN (coordinator, PLAN-020 S2): where No priority goes when Priority is reversed. Today it is a
 * missing value, so it stays last both ways. Returning 5 for it instead would put it first when
 * reversed, and nothing else changes.
 */
const priorityOf = (issue: OrderableIssue): number | undefined =>
  issue.priority >= 1 && issue.priority <= 4 ? issue.priority : undefined;

const byNumber = (a: number, b: number): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The comparator of `ordering` over `lookups` (SPEC-020 §4.2). Build it once per sort.
 */
export function compareIssues<I extends ComparableIssue>(
  ordering: IssueOrdering,
  lookups: OrderLookups,
): Comparator<I> {
  const { field, reversed } = ordering;
  if (field === 'manual') return compareManual;

  const statusById = new Map(lookups.statuses.map((status) => [status.id, status]));
  const nameById = new Map(lookups.users.map((user) => [user.id, user.displayName]));

  if (field === 'priority') {
    const primary = onKey(priorityOf, byNumber, reversed);
    // SPEC-012 D17: ties by updatedAt newest first, then number highest first, then id (Q5).
    return (a, b) => primary(a, b) || compareIssuesInGroup(a, b) || compareText(a.id, b.id);
  }

  const primary = ((): Comparator<I> => {
    switch (field) {
      case 'title':
        return (a, b) => {
          const order = compareNames(a.title, b.title);
          return reversed ? -order : order;
        };
      case 'status':
        return onKey(
          (issue: I) => statusById.get(issue.statusId),
          (a, b) =>
            statusOrderRank(a.category) - statusOrderRank(b.category) ||
            compareText(a.position, b.position),
          reversed,
        );
      case 'assignee':
        return onKey(
          (issue: I) => (issue.assigneeId === null ? undefined : nameById.get(issue.assigneeId)),
          compareNames,
          reversed,
        );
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
        return onKey((issue: I) => issue.dueDate ?? undefined, compareText, reversed);
      case 'estimate':
        return onKey(
          (issue: I) =>
            issue.estimate !== null && Number.isFinite(issue.estimate) ? issue.estimate : undefined,
          (a, b) => b - a,
          reversed,
        );
    }
  })();
  return (a, b) => primary(a, b) || compareManual(a, b);
}
