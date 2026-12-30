/**
 * The rules of `triage.accept`, `decline` and `snooze` (SPEC-042 §4, §5; PLAN-042 S3), over
 * `IssueAccess` and the repo, so unit tests run them in memory. Accept and decline are ordinary
 * edits (`updateIssue`) that must still find the issue in Triage under its lock (E-1).
 */
import {
  canTriage,
  issueLockModeOf,
  snoozeProblem,
  TRIAGE_MESSAGES,
  type Actor,
  type IssueChangeSet,
} from '@surface/domain';
import { SurfaceError } from '../../executor/errors.js';
import { updateIssue, type IssueRow, type IssueWriteContext } from '../issues/core.js';

export interface TriageTarget {
  readonly issueId: string;
  readonly teamId: string;
  readonly teamKey: string;
}

/** §5: everyone but the team's members and the Admins who see the issue is refused. */
export function assertReviewer(actor: Actor, target: TriageTarget): void {
  if (!canTriage(actor, target.teamId)) {
    throw new SurfaceError('FORBIDDEN', TRIAGE_MESSAGES.notReviewer(target.teamKey));
  }
}

export async function leaveTriage(
  ctx: IssueWriteContext,
  target: TriageTarget,
  statusId: string,
): Promise<{ readonly row: IssueRow; readonly changes: IssueChangeSet }> {
  return updateIssue(ctx, {
    issueId: target.issueId,
    teamId: target.teamId,
    statusId,
    requireTriage: true,
    addLabelIds: [],
    removeLabelIds: [],
  });
}

/**
 * `triage.accept`: the status given, else the default read under the team's row (E-6), which
 * the caller's `shareTeam` holds.
 */
export async function acceptStatus(
  ctx: IssueWriteContext,
  target: TriageTarget,
  requested: string | undefined,
): Promise<string> {
  assertReviewer(ctx.actor, target);
  await ctx.access.lockOrder();
  const team = await ctx.access.shareTeam(target.teamId);
  if (team === undefined) throw new SurfaceError('NOT_FOUND', 'Issue not found.');
  const statusId = requested ?? team.defaultStatusId;
  const category = await ctx.access.statusCategory(statusId);
  if (category === 'triage' || category === 'canceled' || category === 'duplicate') {
    throw new SurfaceError('INVALID_INPUT', TRIAGE_MESSAGES.acceptStatus, {
      issues: [{ path: ['status'], message: TRIAGE_MESSAGES.acceptStatus }],
    });
  }
  return statusId;
}

/** `triage.decline`'s status: the team's first Canceled one. */
export async function declineStatus(ctx: IssueWriteContext, target: TriageTarget): Promise<string> {
  assertReviewer(ctx.actor, target);
  await ctx.access.lockOrder();
  await ctx.access.shareTeam(target.teamId);
  const statuses = await ctx.access.teamStatuses(target.teamId);
  const canceled = statuses.find((status) => status.category === 'canceled');
  if (canceled === undefined) throw new Error(`Team ${target.teamId} has no Canceled status`);
  return canceled.id;
}

/** `triage.snooze` (§4.4): no history and no event; an unchanged time writes nothing. */
export async function snoozeIssue(
  ctx: IssueWriteContext,
  target: TriageTarget,
  until: Date | null,
): Promise<IssueRow> {
  assertReviewer(ctx.actor, target);
  const problem = until === null ? undefined : snoozeProblem(until.toISOString(), ctx.now);
  if (problem !== undefined) {
    throw new SurfaceError('INVALID_INPUT', problem, {
      issues: [{ path: ['until'], message: problem }],
    });
  }
  const issue = await ctx.access.lockIssue(target.issueId, issueLockModeOf('issue.update'));
  // The reviewer check was for the team the issue was resolved in.
  if (issue.teamId !== target.teamId) {
    throw new SurfaceError('CONFLICT', 'This issue moved to another team. Reload and try again.');
  }
  if ((await ctx.access.statusCategory(issue.statusId)) !== 'triage') {
    throw new SurfaceError('CONFLICT', TRIAGE_MESSAGES.gone);
  }
  if (issue.snoozedUntil?.getTime() === until?.getTime()) return issue;
  const patch = { snoozedUntil: until };
  await ctx.repo.updateWhere('Issue', [issue.id], patch, { touchUpdatedAt: false });
  return { ...issue, snoozedUntil: until };
}
