/** Keeps `sourceOpen` of an issue's `blocks` rows equal to the issue's state (SPEC-030 §4.2). */
import { isSourceOpen, isStatusCategory } from '@surface/domain';
import { and, asc, eq, ne } from 'drizzle-orm';
import { issueRelations, issues, workflowStatuses } from '../db/schema/index.js';
import type { HandlerContext } from '../executor/context.js';

/** Call after the issue row lock, once the operation's writes to the issue are done. */
export async function refreshSourceOpen(
  ctx: Pick<HandlerContext, 'tx' | 'repo'>,
  issueId: string,
): Promise<void> {
  const [issue] = await ctx.tx
    .select({
      category: workflowStatuses.category,
      archivedAt: issues.archivedAt,
      deletedAt: issues.deletedAt,
    })
    .from(issues)
    .innerJoin(workflowStatuses, eq(workflowStatuses.id, issues.statusId))
    .where(eq(issues.id, issueId));
  if (issue === undefined || !isStatusCategory(issue.category)) return;
  const open = isSourceOpen({ ...issue, category: issue.category });
  const stale = await ctx.tx
    .select({ id: issueRelations.id })
    .from(issueRelations)
    .where(
      and(
        eq(issueRelations.sourceId, issueId),
        eq(issueRelations.type, 'blocks'),
        ne(issueRelations.sourceOpen, open),
      ),
    )
    .orderBy(asc(issueRelations.id));
  for (const { id } of stale) await ctx.repo.update('IssueRelation', id, { sourceOpen: open });
}
