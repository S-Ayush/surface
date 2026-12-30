/**
 * `issue.bulkCreate` (SPEC-030 §6): the single create, once per title, in one transaction. Titles
 * are validated by the input schema, so a bad line refuses the batch before anything is written.
 */
import { issueBulkCreate } from '@surface/operations';
import { uuidv7 } from '../../db/uuidv7.js';
import { handler } from '../../executor/context.js';
import { resolved } from '../teams/shared.js';
import { issueOutput, issueWriteContext } from './access.js';
import { createIssue } from './core.js';
import { applyIssuePlan, planIssueWrite } from './planning.js';
import { creatorOf, optionalId } from './shared.js';

export default handler(issueBulkCreate, async (ctx, input) => {
  const teamId = resolved(ctx.refs['team'], 'team').id;
  const parentId = optionalId(ctx, 'parent');
  const created: { id: string; identifier: string }[] = [];
  for (const [at, title] of input.titles.entries()) {
    const id = input.ids?.[at] ?? uuidv7();
    const plan = await planIssueWrite(ctx, {
      teamId,
      newId: id,
      statusId: optionalId(ctx, 'status'),
      input: {
        cycleId: input.cycle === null ? null : optionalId(ctx, 'cycle'),
        projectId: input.project === null ? null : optionalId(ctx, 'project'),
        milestoneId: undefined,
        parentId,
      },
    });
    const row = await createIssue(issueWriteContext(ctx), {
      id,
      team: { id: teamId },
      teamRef: input.team,
      title,
      statusId: plan.statusId ?? optionalId(ctx, 'status'),
      statusRef: input.status,
      priority: input.priority ?? plan.parentPriority,
      assigneeId: optionalId(ctx, 'assignee') ?? null,
      labelIds: [],
      estimate: null,
      dueDate: null,
      creatorId: creatorOf(ctx),
      description: undefined,
    });
    const output = await issueOutput(ctx, await applyIssuePlan(ctx, plan, row, { created: true }));
    created.push({ id: output.id, identifier: output.identifier });
  }
  return { issues: created };
});
