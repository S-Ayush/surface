/**
 * The triage rules (SPEC-042 §4, §5; PLAN-042 S1). Pure functions, shared by the client's
 * `optimistic` and the server's handlers, so both decide the same way.
 */
import type { Filter } from './filter/index.js';
import type { TriageOutcome } from './notification.js';
import type { StatusCategory } from './status-category.js';

/** The two triage timestamps of an issue. `T` is a `Date` or an ISO string. */
export interface TriageTimestamps<T> {
  readonly triagedAt: T | null;
  readonly snoozedUntil: T | null;
}

/**
 * The triage timestamps after a status change from a status of `from` (null for a create) to one
 * of `to` (§4.2, §4.3): entering Triage clears both, leaving it stamps `triagedAt` and ends any
 * snooze. Called next to `statusSideEffects` by every path that writes a status.
 */
export function triageSideEffects<T>(
  from: StatusCategory | null,
  to: StatusCategory,
  now: T,
  current: TriageTimestamps<T>,
): TriageTimestamps<T> {
  if (from !== to && to === 'triage') return { triagedAt: null, snoozedUntil: null };
  if (from !== to && from === 'triage') return { triagedAt: now, snoozedUntil: null };
  // Only the two fields, never `current` itself: callers spread the result into a patch.
  return { triagedAt: current.triagedAt, snoozedUntil: current.snoozedUntil };
}

/** What leaving Triage for a status of `to` is called (§4.3). */
export function triageOutcome(to: StatusCategory): TriageOutcome {
  if (to === 'canceled') return 'declined';
  return to === 'duplicate' ? 'duplicate' : 'accepted';
}

/** Who may move an issue into or out of Triage (§5): a member, or an Admin who can see it. */
export function canTriage(
  actor: { readonly role?: string | undefined; readonly memberOf: readonly string[] },
  teamId: string,
): boolean {
  return actor.role === 'admin' || actor.memberOf.includes(teamId);
}

/**
 * Where a new issue goes (§4.2): `triage` for someone who isn't a member of a team with triage on,
 * else the status given or the team's default (`given`). An Admin who isn't a member is a
 * non-member here.
 */
export function triageEntry(facts: {
  readonly triageEnabled: boolean;
  readonly member: boolean;
}): 'triage' | 'given' {
  return facts.triageEnabled && !facts.member ? 'triage' : 'given';
}

/**
 * Where an issue lands in another team (§4.2): `triage`, the team's `default` status (a Triage
 * issue that can't stay in Triage), or what the move would pick anyway (`plan`).
 */
export function triageMoveEntry(facts: {
  readonly targetTriage: boolean;
  readonly member: boolean;
  readonly fromTriage: boolean;
  /** A duplicate stays one (INV-11). */
  readonly duplicate?: boolean | undefined;
}): 'triage' | 'default' | 'plan' {
  if (facts.duplicate === true) return 'plan';
  if (facts.targetTriage && (!facts.member || facts.fromTriage)) return 'triage';
  return facts.fromTriage ? 'default' : 'plan';
}

/** A status as `showsTriage` reads it. */
export interface TriageStatusFacts {
  readonly id: string;
  readonly name: string;
  readonly category: string;
}

/**
 * Whether a list with this filter shows Triage issues (§4.6): only when the filter names Triage by
 * an `eq` or `in` condition, at any depth, on `status` (by id or name) or `status.category`, or
 * asks for an issue's sub-issues (`parent`).
 */
export function showsTriage(
  filter: Filter | undefined,
  statuses: readonly TriageStatusFacts[],
): boolean {
  if (filter === undefined) return false;
  if ('and' in filter) return filter.and.some((child) => showsTriage(child, statuses));
  if ('or' in filter) return filter.or.some((child) => showsTriage(child, statuses));
  if (filter.op !== 'eq' && filter.op !== 'in') return false;
  const values = (Array.isArray(filter.value) ? filter.value : [filter.value]).map((value) =>
    String(value).toLowerCase(),
  );
  if (filter.field === 'parent') return true;
  if (filter.field === 'status.category') return values.includes('triage');
  if (filter.field !== 'status') return false;
  return statuses.some(
    (status) =>
      status.category === 'triage' &&
      (values.includes(status.id.toLowerCase()) || values.includes(status.name.toLowerCase())),
  );
}
