/**
 * The rules of `issue.delete` and `issue.restore` (SPEC-015 §4.2, §4.8, §5.1, §6.4), written
 * against `LifecycleAccess` (the issue lock and two plain reads) and the repo, so the unit tests
 * run them in memory, with interleaved fake transactions, while the handlers run them on Postgres.
 *
 * Lock order (SPEC-011 §4.8): the issue row is the only lock, taken first in `lifecycle` mode
 * (the table's mode for both operations). Both read nothing they don't hold: the lock returns the
 * row, and the transition is `lifecycleStep` on it. Two of them on one issue therefore run one
 * after the other, and the second sees what the first committed (E3).
 *
 * Idempotence (§4.2): deleting a deleted issue, or restoring a live one, writes nothing, records
 * no history and emits no event.
 */
import {
  issueLockModeOf,
  lifecycleRefusal,
  lifecycleStep,
  type Actor,
  type LifecycleConflict,
  type IssueLockMode,
} from '@surface/domain';
import type { DomainEvent } from '../../executor/context.js';
import { SurfaceError } from '../../executor/errors.js';
import {
  RESTORE_RELOG_LIMIT,
  type LifecycleHistoryKind,
  type LockedIssue,
} from '../../issues/lifecycle.js';
import type { ModelName } from '../../sync/models.js';
import type { Repo } from '../../sync/repo.js';
import type { IssueRow } from './core.js';

/** Reads and locks. Every method runs in the operation's transaction. */
export interface LifecycleAccess {
  /** `lockIssueForWrite` in `mode`. */
  lockIssue(issueId: string, mode: IssueLockMode): Promise<LockedIssue>;
  /** `ENG-42`, for a refusal (a plain read; the transaction then rolls back). */
  identifier(issue: LockedIssue): Promise<string>;
  /**
   * `lockIssuesForWrite` (PLAN-022 S9a): a chunk's issues in one ascending-id statement, as the
   * actor sees them; a missing and an invisible issue are both absent. Never throws, no mode.
   */
  lockIssues(issueIds: readonly string[]): Promise<LockedIssue[]>;
  /** `ENG-42` for each row in ONE plain read after the locks (the words and results of a bulk call). */
  identifiersOf(
    rows: readonly {
      readonly id: string;
      readonly teamId: string;
      readonly number: number | null;
    }[],
  ): Promise<Map<string, string>>;
  /**
   * The issue's rows of each eager child model a restore logs again (SPEC-015 §5.1), ascending
   * by id. Empty until PLAN-014 S4a registers Attachment.
   */
  relogRows(issueId: string): Promise<readonly RelogRows[]>;
}

export interface RelogRows {
  readonly model: ModelName;
  readonly ids: readonly string[];
}

export interface LifecycleContext {
  readonly access: LifecycleAccess;
  readonly repo: Repo;
  readonly actor: Actor;
  readonly now: Date;
  readonly emit: (event: DomainEvent) => void;
  /** Writes one history entry of `kind` for the issue, in this transaction (§4.8). */
  readonly history: (kind: LifecycleHistoryKind, issue: IssueRow) => Promise<void>;
}

export interface LifecycleResult {
  /** The issue as stored afterwards. */
  readonly row: IssueRow;
  /** False for a no-op: nothing was written, recorded or emitted. */
  readonly changed: boolean;
}

/** Without the lock's `state`, so outputs and tests see the stored row only. */
function stored(issue: LockedIssue): IssueRow {
  const { state: _state, ...row } = issue;
  return row;
}

function event(type: string, row: IssueRow): DomainEvent {
  return {
    type,
    subject: { type: 'issue', id: row.id },
    data: { teamId: row.teamId, number: row.number },
  };
}

/**
 * What `issue.delete` and `issue.bulkDelete` decide for one locked issue (PLAN-022 S11): no
 * write, so a bulk call can plan every element before it applies any.
 */
export type DeletePlan =
  | { readonly kind: 'noop'; readonly row: IssueRow }
  | { readonly kind: 'moves'; readonly issue: LockedIssue; readonly deletedAt: Date | null };

export function planDelete(issue: LockedIssue, now: Date): DeletePlan {
  const step = lifecycleStep('delete', issue, now, now);
  if (step.kind === 'noop') return { kind: 'noop', row: stored(issue) };
  if (step.kind !== 'moves') throw new Error(`issue.delete cannot ${step.kind}`);
  return { kind: 'moves', issue, deletedAt: step.stamps.deletedAt };
}

/** The writes of a delete that moves: the `U`, the history entry and the event (SPEC-015 §5.1). */
export async function applyDelete(
  ctx: LifecycleContext,
  plan: Extract<DeletePlan, { kind: 'moves' }>,
): Promise<IssueRow> {
  // One `U` with the full row; the client drops the issue on it (SPEC-015 §5.1). The system
  // actor has no user, so it leaves `deletedById` null (§4.1).
  const row = await ctx.repo.update('Issue', plan.issue.id, {
    deletedAt: plan.deletedAt,
    deletedById: ctx.actor.userId ?? null,
  });
  await ctx.history('deleted', row);
  ctx.emit(event('issue.deleted', row));
  return row;
}

/** `issue.delete`: Live or Archived → Deleted, keeping `archivedAt` until a restore (§4.2). */
export async function deleteIssue(
  ctx: LifecycleContext,
  issueId: string,
): Promise<LifecycleResult> {
  const issue = await ctx.access.lockIssue(issueId, issueLockModeOf('issue.delete'));
  const plan = planDelete(issue, ctx.now);
  if (plan.kind === 'noop') return { row: plan.row, changed: false };
  return { row: await applyDelete(ctx, plan), changed: true };
}

/** What a restore decides for one locked issue; a conflict carries what its message needs. */
export type RestorePlan =
  | { readonly kind: 'noop'; readonly row: IssueRow }
  | { readonly kind: 'conflict'; readonly issue: LockedIssue; readonly conflict: LifecycleConflict }
  | { readonly kind: 'moves'; readonly issue: LockedIssue };

export function planRestore(issue: LockedIssue, now: Date): RestorePlan {
  const step = lifecycleStep('restore', issue, now, now);
  if (step.kind === 'noop') return { kind: 'noop', row: stored(issue) };
  if (step.kind === 'conflict') return { kind: 'conflict', issue, conflict: step.conflict };
  if (step.kind !== 'moves') throw new Error(`issue.restore cannot ${step.kind}`);
  return { kind: 'moves', issue };
}

/**
 * The writes of a restore that moves: `V` for `archivedAt` and `U` for `deletedAt`, a `U` per row
 * of each eager child the client dropped with the issue (AC-21), the history entry and the event.
 */
export async function applyRestore(
  ctx: LifecycleContext,
  plan: Extract<RestorePlan, { kind: 'moves' }>,
): Promise<IssueRow> {
  const { access, repo } = ctx;
  const { issue } = plan;
  let row = stored(issue);
  // `unarchive` logs `V` and sets `updatedAt`; `update` logs `U` and sets it too.
  if (issue.archivedAt !== null) row = await repo.unarchive('Issue', issue.id);
  if (issue.deletedAt !== null) {
    row = await repo.update('Issue', issue.id, { deletedAt: null, deletedById: null });
  }
  for (const { model, ids } of await access.relogRows(issue.id)) {
    // An empty patch writes nothing and logs each row again, as stored (SPEC-011 §5.1); at most
    // `RESTORE_RELOG_LIMIT` per model (SPEC-014 D20 caps an issue at 100 attachments).
    const capped = ids.slice(0, RESTORE_RELOG_LIMIT);
    if (capped.length > 0) await repo.updateWhere(model, capped, {}, { touchUpdatedAt: false });
  }
  await ctx.history('restored', row);
  ctx.emit(event('issue.restored', row));
  return row;
}

/**
 * `issue.restore`: Archived or Deleted → Live, clearing both (D12), only before `purgeAfter` for
 * a deleted issue (E4). Sets `updatedAt` to now, so the auto-archive job leaves it alone for a
 * full period (E20). Logs `V` for `archivedAt` and `U` for `deletedAt` (both for an issue that is
 * both), then a `U` per row of each eager child the client dropped with the issue (AC-21).
 */
export async function restoreIssue(
  ctx: LifecycleContext,
  issueId: string,
): Promise<LifecycleResult> {
  const issue = await ctx.access.lockIssue(issueId, issueLockModeOf('issue.restore'));
  const plan = planRestore(issue, ctx.now);
  if (plan.kind === 'noop') return { row: plan.row, changed: false };
  if (plan.kind === 'conflict') {
    throw new SurfaceError(
      'CONFLICT',
      lifecycleRefusal(await ctx.access.identifier(issue), plan.conflict),
    );
  }
  return { row: await applyRestore(ctx, plan), changed: true };
}
