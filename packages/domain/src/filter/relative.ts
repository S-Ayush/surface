/**
 * Relative dates in an Issue filter, made absolute once per read (SPEC-021 §3.2 item 9, §4.6,
 * E52). The server never resolves a relative value itself (its zone is UTC): the client resolves
 * every relative day and instant with one snapshot, then sends and evaluates that tree.
 */
import { ISSUE_FILTER_FIELDS } from '../issue.js';
import type { Filter } from './ast.js';
import type { FilterFields } from './fields.js';
import { resolveFilter } from './resolve.js';

/** The moment and zone one pass resolves against. */
export interface RelativeSnapshot {
  /** Milliseconds since the epoch. */
  readonly now: number;
  /** The viewer's IANA zone, which decides what "today" is for `dueDate`. */
  readonly timeZone: string;
}

/**
 * The same tree with every relative day (`dueDate`) and instant (`createdAt`, `updatedAt`,
 * `startedAt`, `completedAt`, `canceledAt`, `archivedAt`) replaced by its absolute value: a
 * `YYYY-MM-DD` day in `snapshot.timeZone`, an ISO instant in UTC. It uses `resolveFilter`, the
 * resolver `filterIssues` uses, so for any `ctx`
 * `filterIssues(rows, resolveRelativeValues(f, s), ctx)` equals
 * `filterIssues(rows, f, {...ctx, now: s.now, timeZone: s.timeZone})`. `me` stays (it depends on
 * the reader, not on the clock). Throws `FilterError` for a value `resolveFilter` refuses.
 */
export function resolveRelativeValues(filter: Filter, snapshot: RelativeSnapshot): Filter {
  if ('and' in filter) return { and: filter.and.map((c) => resolveRelativeValues(c, snapshot)) };
  if ('or' in filter) return { or: filter.or.map((c) => resolveRelativeValues(c, snapshot)) };
  const fields: FilterFields = ISSUE_FILTER_FIELDS;
  const type = Object.hasOwn(fields, filter.field) ? fields[filter.field]?.type : undefined;
  if (type !== 'instant' && type !== 'day') return filter;
  if (filter.op === 'exists') return filter;
  const ctx = { now: snapshot.now, timeZone: snapshot.timeZone, me: null };
  const resolved = resolveFilter(filter, ISSUE_FILTER_FIELDS, ctx);
  if (resolved.kind !== 'cond' || resolved.op === 'exists') return filter;
  const { value } = resolved;
  if (typeof value === 'number') {
    return { ...filter, value: new Date(value).toISOString() };
  }
  return typeof value === 'string' ? { ...filter, value } : filter;
}
