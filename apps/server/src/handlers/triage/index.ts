/** `triage.list`, `accept`, `decline` and `snooze` (SPEC-042 §6; PLAN-042 S3). */
import * as ops from '@surface/operations';
import { uuidv7 } from '../../db/uuidv7.js';
import { handler, type HandlerContext } from '../../executor/context.js';
import { refreshSourceOpen } from '../../issues/relations.js';
import { commentWriteContext } from '../comments/access.js';
import { createComment } from '../comments/core.js';
import { issueOutput, issueOutputsWithoutReactions, issueWriteContext } from '../issues/access.js';
import { triageListModel, triageQueueModel } from '../issues/list-model.js';
import { applyIssuePlan, planIssueWrite } from '../issues/planning.js';
import { optionalId } from '../issues/shared.js';
import { resolved } from '../teams/shared.js';
import {
  acceptStatus,
  declineStatus,
  leaveTriage,
  snoozeIssue,
  type TriageTarget,
} from './core.js';

function targetOf(ctx: HandlerContext): TriageTarget {
  const row = resolved(ctx.refs['issue'], 'issue');
  const { teamId, teamKey } = row;
  if (typeof teamId !== 'string' || typeof teamKey !== 'string') {
    throw new Error('Issue reference is missing its team');
  }
  return { issueId: row.id, teamId, teamKey };
}

/** The locks `issue.update` takes before the issue row (SPEC-011 §4.8), for a status change. */
const planFor = (ctx: HandlerContext, { issueId, teamId }: TriageTarget, statusId: string) =>
  planIssueWrite(ctx, { teamId, issueId, statusId, previousCategory: 'triage', input: {} });

/** The status change both actions make, with what follows it in `issue.update`. */
async function leaveFor(
  ctx: HandlerContext,
  target: TriageTarget,
  statusId: string,
  plan: Awaited<ReturnType<typeof planIssueWrite>>,
) {
  const { issueId } = target;
  const { row } = await leaveTriage(issueWriteContext(ctx), target, plan.statusId ?? statusId);
  await refreshSourceOpen(ctx, issueId);
  await ctx.enqueueIssueAutomation(issueId);
  return issueOutput(ctx, await applyIssuePlan(ctx, plan, row, { created: false }));
}

const list = handler(ops.triageList, async (ctx, input) => {
  const team = resolved(ctx.refs['team'], 'team');
  const model = input.includeSnoozed === true ? triageListModel : triageQueueModel;
  const page = await ctx.query.list(model, {
    filter: {
      and: [
        { field: 'team', op: 'eq', value: team.id },
        { field: 'status.category', op: 'eq', value: 'triage' },
      ],
    },
    cursor: input.cursor,
    limit: input.limit,
    withTotal: false,
  });
  const outputs = await issueOutputsWithoutReactions(ctx, page.nodes);
  const nodes = outputs.map((output, at) => ({
    ...output,
    snoozedUntil: page.nodes[at]?.snoozedUntil?.toISOString() ?? null,
  }));
  return { ...page, nodes };
});

const accept = handler(ops.triageAccept, async (ctx) => {
  const target = targetOf(ctx);
  const statusId = await acceptStatus(issueWriteContext(ctx), target, optionalId(ctx, 'status'));
  return leaveFor(ctx, target, statusId, await planFor(ctx, target, statusId));
});

const decline = handler(ops.triageDecline, async (ctx, input) => {
  const target = targetOf(ctx);
  const statusId = await declineStatus(issueWriteContext(ctx), target);
  // The comment locks the issue row, so every lock that comes before it is taken now.
  const plan = await planFor(ctx, target, statusId);
  await issueWriteContext(ctx).access.shareStatus(plan.statusId ?? statusId);
  // The comment first (§6), in this transaction: a refused status change takes it back.
  if (input.comment !== undefined) {
    await createComment(commentWriteContext(ctx), {
      id: uuidv7(),
      issueId: target.issueId,
      body: input.comment,
    });
  }
  return leaveFor(ctx, target, statusId, plan);
});

const snooze = handler(ops.triageSnooze, async (ctx, input) => {
  const until = input.until === null ? null : new Date(input.until);
  return issueOutput(ctx, await snoozeIssue(issueWriteContext(ctx), targetOf(ctx), until));
});

export const TRIAGE_HANDLERS = [list, accept, decline, snooze] as const;
