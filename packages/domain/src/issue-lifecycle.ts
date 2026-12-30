/**
 * An issue's lifecycle (SPEC-015 §4): its state, the 30-day boundary, the transitions of §4.2,
 * the refusal messages, and the lifecycle rule table of §4.3 as data. Shared by the server's
 * `lockIssueForWrite` and handlers and by the client (optimistic code, `ui.available`), so both
 * sides decide the same way. PLAN-011 S3 added the state and the edit refusal; PLAN-015 S1 adds
 * the rest.
 */

/** Live, Archived or Deleted. A purged issue has no row, so no state. */
export const ISSUE_LIFECYCLES = ['live', 'archived', 'deleted'] as const;
export type IssueLifecycle = (typeof ISSUE_LIFECYCLES)[number];

export interface LifecycleFields {
  /** Any truthy value means set: an ISO string on the client, a `Date` on the server. */
  readonly archivedAt: unknown;
  readonly deletedAt: unknown;
}

const isSet = (value: unknown): boolean => value !== null && value !== undefined;

/** Deleted whenever `deletedAt` is set, whatever `archivedAt` is (SPEC-015 §4.1). */
export function lifecycleOf(issue: LifecycleFields): IssueLifecycle {
  if (isSet(issue.deletedAt)) return 'deleted';
  return isSet(issue.archivedAt) ? 'archived' : 'live';
}

/**
 * Why a direct edit of an issue (or of its children) is refused in `state`, or undefined when it
 * is live (SPEC-015 §4.3). `identifier` is `ENG-42`. It holds even for an edit that changes
 * nothing (SPEC-011 E12).
 */
export function editRefusal(identifier: string, state: IssueLifecycle): string | undefined {
  return state === 'live' ? undefined : lockedMessage(identifier, state);
}

/** The §4.2 message for an edit of an archived or deleted issue. */
function lockedMessage(identifier: string, state: 'archived' | 'deleted'): string {
  return state === 'archived'
    ? `${identifier} is archived. Restore it to edit it.`
    : `${identifier} was deleted. Restore it to edit it.`;
}

// ---------------------------------------------------------------------------------------------
// The 30-day boundary (SPEC-015 §4.2)

/** How long a deleted issue stays restorable: 30 × 24 h, so daylight saving never shifts it. */
export const RETENTION_HOURS = 720;
const RETENTION_MS = RETENTION_HOURS * 60 * 60 * 1000;

/** `deletedAt + 720 h`, in UTC. From then on the issue can't be restored and may be purged. */
export function purgeAfter(deletedAt: Date | string): Date {
  const at = typeof deletedAt === 'string' ? Date.parse(deletedAt) : deletedAt.getTime();
  if (Number.isNaN(at)) throw new Error(`Not a timestamp: ${String(deletedAt)}`);
  return new Date(at + RETENTION_MS);
}

/** A deleted issue's `deletedAt` as a timestamp the boundary reads, or undefined when not set. */
function deletedAtOf(issue: LifecycleFields): Date | string | undefined {
  const value = issue.deletedAt;
  return value instanceof Date || typeof value === 'string' ? value : undefined;
}

/**
 * Whether `issue.restore` would bring the issue back to Live at `now`: an archived issue always
 * (no time limit), a deleted one only while `now < purgeAfter` (D6), a live one never (there is
 * nothing to restore; the restore is a no-op).
 */
export function canRestore(issue: LifecycleFields, now: Date): boolean {
  switch (lifecycleOf(issue)) {
    case 'live':
      return false;
    case 'archived':
      return true;
    case 'deleted': {
      const deletedAt = deletedAtOf(issue);
      return deletedAt !== undefined && now.getTime() < purgeAfter(deletedAt).getTime();
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Views (SPEC-015 §5.2; PLAN-015 S4)

/**
 * The lists an issue can appear in: the live lists (team issues, My issues), the archive page's
 * Issues tab and its Recently deleted issues tab. Every list view filters with `inIssueView`, so a
 * row (an optimistic one too) never shows in the wrong view, whatever the server sent.
 */
export const ISSUE_LIST_VIEWS = ['active', 'archived', 'deleted'] as const;
export type IssueListView = (typeof ISSUE_LIST_VIEWS)[number];

/**
 * Whether `issue` belongs in `view` at `now` (§5.2): live issues in `active`; archived (and not
 * deleted) ones in `archived`; deleted ones in `deleted` only while `now < purgeAfter`, as the
 * server leaves them out from then on (§3.3), even before the job has run.
 */
export function inIssueView(issue: LifecycleFields, view: IssueListView, now: Date): boolean {
  const state = lifecycleOf(issue);
  switch (view) {
    case 'active':
      return state === 'live';
    case 'archived':
      return state === 'archived';
    case 'deleted': {
      if (state !== 'deleted') return false;
      const deletedAt = deletedAtOf(issue);
      return deletedAt !== undefined && now.getTime() < purgeAfter(deletedAt).getTime();
    }
  }
}

/**
 * Whether `message` is the §4.2 refusal of an edit to an archived or deleted issue (E1, E2): the
 * client then offers **Copy text**, because the page turns read-only and the typing would be lost.
 */
export function isLockedRefusal(message: string): boolean {
  return /^\S+ (?:is archived|was deleted)\. Restore it to edit it\.$/.test(message);
}

// ---------------------------------------------------------------------------------------------
// Transitions (SPEC-015 §4.2)

/** What an operation does to an issue's lifecycle, as the rule table groups operations. */
export const LIFECYCLE_ACTIONS = [
  /** A direct edit of the issue or its children (`issue.update`, comments, …). */
  'edit',
  'delete',
  'restore',
  'purge',
  /** The `auto-archive` and `auto-close` jobs: live issues only. */
  'autoArchive',
  /** A settings cascade or system write: applies in every state, changes no state. */
  'cascade',
] as const;
export type LifecycleAction = (typeof LIFECYCLE_ACTIONS)[number];

/** Why an operation is refused, and the §4.2 message for each (`lifecycleRefusal`). */
export type LifecycleConflict = 'archived' | 'deleted' | 'expired' | 'notDeleted';

/** The `archivedAt` and `deletedAt` an issue has after a transition. */
export interface LifecycleStamps<T> {
  readonly archivedAt: T | null;
  readonly deletedAt: T | null;
}

/**
 * The result of an action on an issue in one state:
 * - `applies`: the operation proceeds and leaves the lifecycle alone (an edit of a live issue, a
 *   cascade);
 * - `noop`: nothing changes, so nothing is written, logged, recorded or emitted (§4.2 idempotence);
 * - `skipped`: a job leaves the issue alone (not live any more);
 * - `conflict`: refused with `CONFLICT` and the message of `lifecycleRefusal`;
 * - `moves`: the issue goes to `to`, with these stamps (`purged`: the row is deleted).
 */
export type LifecycleStep<T> =
  | { readonly kind: 'applies' }
  | { readonly kind: 'noop' }
  | { readonly kind: 'skipped' }
  | { readonly kind: 'conflict'; readonly conflict: LifecycleConflict }
  | { readonly kind: 'moves'; readonly to: IssueLifecycle; readonly stamps: LifecycleStamps<T> }
  | { readonly kind: 'purged' };

/**
 * SPEC-015 §4.2 as a function: what `action` does to `issue` at `now`. Delete keeps `archivedAt`
 * (it comes back only with a restore, which clears both, D12). The server handlers and the
 * property test run it; the stamps it returns are what the handler writes.
 */
export function lifecycleStep<T>(
  action: LifecycleAction,
  issue: LifecycleStamps<T>,
  now: Date,
  stamp: T,
): LifecycleStep<T> {
  const state = lifecycleOf(issue);
  switch (action) {
    case 'cascade':
      return { kind: 'applies' };
    case 'edit':
      return state === 'live' ? { kind: 'applies' } : { kind: 'conflict', conflict: state };
    case 'autoArchive':
      return state === 'live'
        ? { kind: 'moves', to: 'archived', stamps: { archivedAt: stamp, deletedAt: null } }
        : { kind: 'skipped' };
    case 'delete':
      return state === 'deleted'
        ? { kind: 'noop' }
        : {
            kind: 'moves',
            to: 'deleted',
            stamps: { archivedAt: issue.archivedAt, deletedAt: stamp },
          };
    case 'restore':
      if (state === 'live') return { kind: 'noop' };
      if (!canRestore(issue, now)) return { kind: 'conflict', conflict: 'expired' };
      return { kind: 'moves', to: 'live', stamps: { archivedAt: null, deletedAt: null } };
    case 'purge':
      return state === 'deleted'
        ? { kind: 'purged' }
        : { kind: 'conflict', conflict: 'notDeleted' };
  }
}

/** The §4.2 message for a refused operation on `identifier` (`ENG-42`). */
export function lifecycleRefusal(identifier: string, conflict: LifecycleConflict): string {
  switch (conflict) {
    case 'archived':
    case 'deleted':
      return lockedMessage(identifier, conflict);
    case 'expired':
      return `${identifier} was deleted more than 30 days ago and can't be restored.`;
    case 'notDeleted':
      return `Delete ${identifier} first.`;
  }
}

// ---------------------------------------------------------------------------------------------
// The automations' periods (SPEC-015 §3.2, §6.3)

/** `at` plus `months` calendar months in UTC, clamping the day like Postgres (Jan 31 + 1 = Feb 28). */
export function addMonthsUtc(at: Date, months: number): Date {
  const result = new Date(at.getTime());
  const day = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + months);
  const last = new Date(
    Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0),
  ).getUTCDate();
  result.setUTCDate(Math.min(day, last));
  return result;
}

const toDate = (value: Date | string | null | undefined): Date | undefined => {
  if (value === null || value === undefined) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error(`Not a timestamp: ${String(value)}`);
  return date;
};

/** The facts auto-archive and auto-close read about an issue (SPEC-015 §6.3). */
export interface AutomationIssueFacts {
  readonly completedAt: Date | string | null;
  readonly canceledAt: Date | string | null;
  readonly updatedAt: Date | string;
}

/**
 * When a closed issue becomes due for auto-archive: `greatest(completedAt, canceledAt,
 * updatedAt) + months` (§6.3). `updatedAt` makes a restored or edited issue wait a fresh period.
 */
export function autoArchiveDueAt(issue: AutomationIssueFacts, months: number): Date {
  const times = [issue.completedAt, issue.canceledAt, issue.updatedAt].flatMap((value) => {
    const date = toDate(value);
    return date === undefined ? [] : [date.getTime()];
  });
  return addMonthsUtc(new Date(Math.max(...times)), months);
}

/** When an open issue becomes due for auto-close: `updatedAt + months` (§6.3, D18). */
export function autoCloseDueAt(issue: { readonly updatedAt: Date | string }, months: number): Date {
  const updated = toDate(issue.updatedAt);
  if (updated === undefined) throw new Error('An issue has no updatedAt');
  return addMonthsUtc(updated, months);
}

// ---------------------------------------------------------------------------------------------
// The lifecycle rule table (SPEC-015 §4.3)

/**
 * How `lockIssueForWrite` treats an issue's lifecycle (SPEC-015 §4.4):
 * - `edit`: a direct edit by a user, API or MCP actor; archived or deleted is `CONFLICT`;
 * - `lifecycle`: delete, restore, purge and the jobs' transitions; the lock returns the state and
 *   the handler applies `lifecycleStep`;
 * - `cascade`: settings cascades and system writes; no check.
 */
export const ISSUE_LOCK_MODES = ['edit', 'lifecycle', 'cascade'] as const;
export type IssueLockMode = (typeof ISSUE_LOCK_MODES)[number];

/**
 * Why a lock in `mode` refuses an issue in `state` (worded by `lifecycleRefusal`), or undefined
 * when the handler may go on: only `edit` refuses, and only outside Live.
 */
export function lockRefusal(
  mode: IssueLockMode,
  state: IssueLifecycle,
): 'archived' | 'deleted' | undefined {
  return mode === 'edit' && state !== 'live' ? state : undefined;
}

/**
 * The outcome a table row lists for one state, in the words of §4.3. `toLiveBeforePurgeAfter` is
 * restore of a deleted issue: Live before `purgeAfter`, `CONFLICT` from then on.
 */
export type LifecycleOutcome =
  | 'applies'
  | 'conflict'
  | 'noop'
  | 'skipped'
  | 'keepsState'
  | 'toArchived'
  | 'toDeleted'
  | 'toLive'
  | 'toLiveBeforePurgeAfter'
  | 'toPurged';

export interface LifecycleRule {
  /** An operation name, or a job's queue name (`files-cleanup`, `trash-purge`). */
  readonly kind: 'operation' | 'job';
  readonly mode: IssueLockMode;
  readonly action: LifecycleAction;
  readonly live: LifecycleOutcome;
  readonly archived: LifecycleOutcome;
  readonly deleted: LifecycleOutcome;
  /** The spec that owns the operation. */
  readonly spec: string;
  /**
   * The plan slice that wires this row's handler to the lock, while it is not built yet. The
   * table test lists these rows as pending; PLAN-015 S5 checks none is left.
   */
  readonly pending?: string;
}

const EDIT = {
  kind: 'operation',
  mode: 'edit',
  action: 'edit',
  live: 'applies',
  archived: 'conflict',
  deleted: 'conflict',
} as const;

const CASCADE = {
  mode: 'cascade',
  action: 'cascade',
  live: 'applies',
  archived: 'keepsState',
  deleted: 'keepsState',
} as const;

const AUTO = {
  kind: 'operation',
  mode: 'lifecycle',
  action: 'autoArchive',
  live: 'applies',
  archived: 'skipped',
  deleted: 'skipped',
  spec: 'SPEC-015',
} as const;

/**
 * SPEC-015 §4.3, one row per operation (or job) that writes an issue or its children. A new
 * operation that does must add its row here, in the same change, and its handler must take the
 * issue lock in the row's mode (`apps/server/test/issue-lifecycle-table.test.ts` fails
 * otherwise). Reads (`issue.get`, `IssueRef`, `/sync/content`, `GET /files/:id`) see every state
 * and take no lock, so they have no row.
 */
export const ISSUE_LIFECYCLE_RULES: Readonly<Record<string, LifecycleRule>> = {
  'issue.update': { ...EDIT, spec: 'SPEC-011' },
  // Per issue, as `issue.update`: an archived or deleted issue is skipped with `CONFLICT`
  // (PLAN-022 S9b, SPEC-015 §4.3).
  'issue.bulkUpdate': { ...EDIT, spec: 'SPEC-022' },
  'issue.updateDescription': { ...EDIT, spec: 'SPEC-011' },
  // SPEC-042 §6: ordinary edits of a Triage issue.
  'triage.accept': { ...EDIT, spec: 'SPEC-042' },
  'triage.decline': { ...EDIT, spec: 'SPEC-042' },
  'triage.snooze': { ...EDIT, spec: 'SPEC-042' },
  'comment.create': { ...EDIT, spec: 'SPEC-013' },
  'comment.update': { ...EDIT, spec: 'SPEC-013' },
  'comment.delete': { ...EDIT, spec: 'SPEC-013' },
  'comment.resolve': { ...EDIT, spec: 'SPEC-013' },
  'comment.reopen': { ...EDIT, spec: 'SPEC-013' },
  'reaction.set': { ...EDIT, spec: 'SPEC-013' },
  'attachment.createFile': { ...EDIT, spec: 'SPEC-014' },
  'attachment.createLink': { ...EDIT, spec: 'SPEC-014' },
  'attachment.update': { ...EDIT, spec: 'SPEC-014' },
  'attachment.delete': { ...EDIT, spec: 'SPEC-014' },
  'issue.delete': {
    kind: 'operation',
    mode: 'lifecycle',
    action: 'delete',
    live: 'toDeleted',
    archived: 'toDeleted',
    deleted: 'noop',
    spec: 'SPEC-015',
  },
  'issue.restore': {
    kind: 'operation',
    mode: 'lifecycle',
    action: 'restore',
    live: 'noop',
    archived: 'toLive',
    deleted: 'toLiveBeforePurgeAfter',
    spec: 'SPEC-015',
  },
  // Per issue, as the single forms: a skip, not a failure, for a refusal (PLAN-022 S11).
  'issue.bulkDelete': {
    kind: 'operation',
    mode: 'lifecycle',
    action: 'delete',
    live: 'toDeleted',
    archived: 'toDeleted',
    deleted: 'noop',
    spec: 'SPEC-022',
  },
  'issue.bulkRestore': {
    kind: 'operation',
    mode: 'lifecycle',
    action: 'restore',
    live: 'noop',
    archived: 'toLive',
    deleted: 'toLiveBeforePurgeAfter',
    spec: 'SPEC-022',
  },
  'issue.purge': {
    kind: 'operation',
    mode: 'lifecycle',
    action: 'purge',
    live: 'conflict',
    archived: 'conflict',
    deleted: 'toPurged',
    spec: 'SPEC-015',
  },
  // Through `removeLabelFromIssues` (`repo.updateWhere`, `touchUpdatedAt: false`), which locks
  // the issues in ascending id after the scope and label rows (PLAN-010 S5).
  'label.delete': { ...CASCADE, kind: 'operation', spec: 'SPEC-010' },
  // The preview job's write (PLAN-014 S4a builds the operation, S4b the job that runs it).
  'attachment.setPreview': { ...CASCADE, kind: 'operation', spec: 'SPEC-014' },
  // Writes the actor's Subscription row, never the issue (SPEC-040 §5.1). The row below is what
  // leaving does in every state; `subscribed: true` on a deleted issue is the handler's own
  // CONFLICT, which one outcome per state can't express.
  'subscription.set': { ...CASCADE, kind: 'operation', spec: 'SPEC-040' },
  // Deletes detached attachment files on any issue; it writes no issue row and takes no issue lock
  // (its row locks are the `files` rows', SPEC-014 §4.5), so its "lock" is the cascade's in name only.
  'files-cleanup': { ...CASCADE, kind: 'job', spec: 'SPEC-014' },
  // The job runs `issue.purge` as the system actor for each issue it selects (SPEC-015 §6.3), so
  // its row is that operation's: it selects only deleted issues past `purgeAfter`, and one
  // restored meanwhile is a CONFLICT the job counts as skipped (D20).
  'trash-purge': {
    kind: 'job',
    mode: 'lifecycle',
    action: 'purge',
    live: 'conflict',
    archived: 'conflict',
    deleted: 'toPurged',
    spec: 'SPEC-015',
  },
  'issue.autoArchive': { ...AUTO },
  'issue.autoClose': { ...AUTO },
};

/** The rule of `operation`; throws for one the table doesn't list (a bug, never input). */
export function lifecycleRule(operation: string): LifecycleRule {
  const rule = ISSUE_LIFECYCLE_RULES[operation];
  if (rule === undefined) {
    throw new Error(`${operation} has no row in the lifecycle rule table (SPEC-015 §4.3)`);
  }
  return rule;
}

/** The lock mode the table gives `operation`'s handler. */
export function issueLockModeOf(operation: string): IssueLockMode {
  return lifecycleRule(operation).mode;
}
