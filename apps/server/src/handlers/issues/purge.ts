import { issuePurge } from '@surface/operations';
import { asc, eq } from 'drizzle-orm';
import { issues } from '../../db/schema/index.js';
import { handler } from '../../executor/context.js';
import { purgeIssue } from '../../issues/purge.js';
import { lifecycleContext } from './lifecycle-access.js';
import { lockIssueTree } from './planning.js';
import { issueTeamOf } from './shared.js';

/** SPEC-015 §4.5: Deleted → Purged, Admin only (the permission); live or archived is CONFLICT. */
export default handler(issuePurge, async (ctx) => {
  // Before the row lock: no parent may change while the children are detached (SPEC-030 §4.3).
  await lockIssueTree(ctx);
  const { access, repo, actor, now, emit } = lifecycleContext(ctx);
  const detach = async (issueId: string) => {
    const children = await ctx.tx
      .select({ id: issues.id })
      .from(issues)
      .where(eq(issues.parentId, issueId))
      .orderBy(asc(issues.id))
      .for('no key update');
    if (children.length > 0) {
      await repo.updateWhere(
        'Issue',
        children.map((row) => row.id),
        { parentId: null, subIssueSortOrder: null },
        { touchUpdatedAt: false },
      );
    }
    const cascaded = await ctx.tx
      .select({ id: issues.id })
      .from(issues)
      .where(eq(issues.deletedWithId, issueId))
      .orderBy(asc(issues.id))
      .for('no key update');
    if (cascaded.length > 0) {
      await repo.updateWhere(
        'Issue',
        cascaded.map((row) => row.id),
        { deletedWithId: null },
        { touchUpdatedAt: false },
      );
    }
  };
  await purgeIssue(
    {
      access,
      tx: ctx.tx,
      files: ctx.files,
      repo,
      actor,
      now,
      emit,
      audit: (...line) => ctx.audit(...line),
      detach,
    },
    issueTeamOf(ctx).id,
  );
  const output: { readonly purged: true } = { purged: true };
  return output;
});
