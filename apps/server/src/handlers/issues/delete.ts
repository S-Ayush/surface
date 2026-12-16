import { purgeAfter } from '@surface/domain';
import { issueDelete } from '@surface/operations';
import { handler } from '../../executor/context.js';
import { refreshSourceOpen } from '../../issues/relations.js';
import { lockIssueTree } from './planning.js';
import { deleteSubIssues } from './sub-issue-cascade.js';
import { issueOutput } from './access.js';
import { lifecycleContext } from './lifecycle-access.js';
import { deleteIssue } from './lifecycle-core.js';
import { issueTeamOf } from './shared.js';

/** SPEC-015 §4.2: Live or Archived → Deleted; a deleted issue is a no-op. */
export default handler(issueDelete, async (ctx) => {
  // A change to a tree takes the tree lock before any row lock (SPEC-030 §4.3).
  await lockIssueTree(ctx);
  const { row, changed } = await deleteIssue(lifecycleContext(ctx), issueTeamOf(ctx).id);
  if (changed) {
    await refreshSourceOpen(ctx, row.id);
    await deleteSubIssues(ctx, row.id);
  }
  // Set by this delete, or by the earlier one a no-op found.
  if (row.deletedAt === null) throw new Error(`Issue ${row.id} is not deleted after issue.delete`);
  return {
    issue: await issueOutput(ctx, row),
    purgeAfter: purgeAfter(row.deletedAt).toISOString(),
  };
});
