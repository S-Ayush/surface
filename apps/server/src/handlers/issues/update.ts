import { issueUpdate } from '@surface/operations';
import { handler } from '../../executor/context.js';
import { issueOutput, issueWriteContext } from './access.js';
import { updateIssue } from './core.js';
import { refreshSourceOpen } from '../../issues/relations.js';
import { applyIssuePlan, planIssueWrite } from './planning.js';
import { issueTeamOf, optionalId, resolvedIds } from './shared.js';

export default handler(issueUpdate, async (ctx, input) => {
  const issue = issueTeamOf(ctx);
  // `null` clears a property; the executor resolves only a present reference.
  const nullable = (value: unknown, field: string) =>
    value === null ? null : optionalId(ctx, field);
  const plan = await planIssueWrite(ctx, {
    teamId: issue.teamId,
    issueId: issue.id,
    statusId: optionalId(ctx, 'status'),
    input: {
      cycleId: nullable(input.cycle, 'cycle'),
      projectId: nullable(input.project, 'project'),
      milestoneId: nullable(input.milestone, 'milestone'),
      parentId: nullable(input.parent, 'parent'),
    },
  });
  const { row, changes } = await updateIssue(issueWriteContext(ctx), {
    issueId: issue.id,
    teamId: issue.teamId,
    title: input.title,
    statusId: plan.statusId ?? optionalId(ctx, 'status'),
    statusRef: input.status,
    priority: input.priority,
    // `null` clears the assignee; the executor resolves only a present one.
    assigneeId: input.assignee === null ? null : optionalId(ctx, 'assignee'),
    estimate: input.estimate,
    dueDate: input.dueDate,
    addLabelIds: resolvedIds(ctx.refs['addLabels']),
    removeLabelIds: resolvedIds(ctx.refs['removeLabels']),
    // A neighbour that didn't resolve is not in `ctx.refs` (orAbsent): absent, whatever the cause.
    position:
      input.position === undefined
        ? undefined
        : {
            afterId: optionalId(ctx, 'position.after'),
            beforeId: optionalId(ctx, 'position.before'),
          },
  });
  if (changes.statusId !== undefined) {
    await refreshSourceOpen(ctx, issue.id);
    await ctx.enqueueIssueAutomation(issue.id);
  }
  return issueOutput(ctx, await applyIssuePlan(ctx, plan, row, { created: false }));
});
