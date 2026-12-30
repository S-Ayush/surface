import { issueCreate } from '@surface/operations';
import { uuidv7 } from '../../db/uuidv7.js';
import { handler } from '../../executor/context.js';
import { resolved } from '../teams/shared.js';
import { descriptionInput, issueOutput, issueWriteContext } from './access.js';
import { createIssue } from './core.js';
import { applyIssuePlan, planIssueWrite } from './planning.js';
import { creatorOf, optionalId, resolvedIds } from './shared.js';

export default handler(issueCreate, async (ctx, input) => {
  // Converted and validated before any lock (§4.3, Q12); `EMPTY_DOC` when absent.
  const description =
    input.description === undefined ? undefined : await descriptionInput(ctx, input.description);
  const id = input.id ?? uuidv7();
  const teamId = resolved(ctx.refs['team'], 'team').id;
  const plan = await planIssueWrite(ctx, {
    teamId,
    newId: id,
    statusId: optionalId(ctx, 'status'),
    input: {
      // `null` means "don't inherit the parent's"; the executor resolves only a present one.
      cycleId: input.cycle === null ? null : optionalId(ctx, 'cycle'),
      projectId: input.project === null ? null : optionalId(ctx, 'project'),
      milestoneId: optionalId(ctx, 'milestone'),
      parentId: optionalId(ctx, 'parent'),
    },
  });
  const row = await createIssue(issueWriteContext(ctx), {
    id,
    team: { id: teamId },
    teamRef: input.team,
    title: input.title,
    statusId: plan.statusId ?? optionalId(ctx, 'status'),
    statusRef: input.status,
    priority: input.priority ?? plan.parentPriority,
    assigneeId: optionalId(ctx, 'assignee') ?? null,
    labelIds: resolvedIds(ctx.refs['labels']),
    estimate: input.estimate ?? null,
    dueDate: input.dueDate ?? null,
    creatorId: creatorOf(ctx),
    description,
  });
  return issueOutput(ctx, await applyIssuePlan(ctx, plan, row, { created: true }));
});
