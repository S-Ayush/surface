import { issueRestore } from '@surface/operations';
import { handler } from '../../executor/context.js';
import { refreshSourceOpen } from '../../issues/relations.js';
import { issueOutput } from './access.js';
import { lockIssueTree } from './planning.js';
import { restoreSubIssues } from './sub-issue-cascade.js';
import { lifecycleContext } from './lifecycle-access.js';
import { restoreIssue } from './lifecycle-core.js';
import { issueTeamOf } from './shared.js';

/** SPEC-015 §4.2: Archived or Deleted → Live (before `purgeAfter`); a live issue is a no-op. */
export default handler(issueRestore, async (ctx) => {
  // A change to a tree takes the tree lock before any row lock (SPEC-030 §4.3).
  await lockIssueTree(ctx);
  const { row, changed } = await restoreIssue(lifecycleContext(ctx), issueTeamOf(ctx).id);
  if (changed) {
    await refreshSourceOpen(ctx, row.id);
    await restoreSubIssues(ctx, row.id);
  }
  return issueOutput(ctx, row);
});
