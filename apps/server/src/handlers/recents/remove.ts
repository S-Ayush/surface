// `recent.remove` (SPEC-023 §4.5, §6; PLAN-023 S10).
import { canSeeGroups, keyTeamLimit } from '@surface/domain';
import { recentRemove } from '@surface/operations';
import { and, eq } from 'drizzle-orm';
import { recents } from '../../db/schema/index.js';
import { handler } from '../../executor/context.js';
import { refNotFound } from '../../executor/refs/sources.js';
import { targetLockAccess } from '../personal/lock-target.js';
import { recentOwner } from './owner.js';

export default handler(recentRemove, async (ctx, input) => {
  const userId = recentOwner(ctx.actor);
  const access = targetLockAccess(ctx);
  await access.lockOwner(userId);
  const ref = ctx.refs['recent'];
  const [row] =
    ref === undefined || !('id' in ref)
      ? []
      : await ctx.tx
          .select()
          .from(recents)
          .where(and(eq(recents.id, ref.id), eq(recents.userId, userId)));
  const limit = keyTeamLimit(ctx.actor);
  if (limit !== null) {
    // A limited key reaches only entries whose issue it sees, and a missing one answers the same,
    // so the answer says nothing about an entry for another team's issue.
    const issue =
      row === undefined || row.issueId === null ? undefined : await access.lockIssue(row.issueId);
    const visible =
      row !== undefined &&
      (row.target !== 'issue' ||
        (issue !== undefined &&
          canSeeGroups(ctx.actor, issue.syncGroups) &&
          limit.includes(issue.teamId)));
    if (!visible) throw refNotFound('RecentRef', input.recent, ['recent']);
  }
  if (row !== undefined) await ctx.repo.purge('Recent', row.id);
  return {};
});
