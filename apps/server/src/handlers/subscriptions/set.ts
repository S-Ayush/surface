/**
 * `subscription.set` (SPEC-040 §5.1, §6). The issue's row lock comes first (every Subscription
 * write happens under it), in `cascade` mode so an archived issue can be unsubscribed; the lock
 * filters by what the actor sees, so an invisible issue is `NOT_FOUND` (E-14).
 */
import { isSubscribed, subscriptionId } from '@surface/domain';
import { subscriptionSet } from '@surface/operations';
import { and, eq } from 'drizzle-orm';
import { subscriptions } from '../../db/schema/index.js';
import { handler } from '../../executor/context.js';
import { SurfaceError } from '../../executor/errors.js';
import { lockIssueForWrite } from '../../issues/lifecycle.js';
import { resolved } from '../teams/shared.js';

export default handler(subscriptionSet, async (ctx, input) => {
  const userId = ctx.actor.userId;
  if (userId === undefined) {
    throw new SurfaceError('FORBIDDEN', 'Subscriptions belong to a user.');
  }
  const issueId = resolved(ctx.refs['issue'], 'issue').id;
  const issue = await lockIssueForWrite(ctx.tx, issueId, { actor: ctx.actor }, 'cascade');
  // Following a deleted issue would notify nobody until a restore, so it is refused; leaving is
  // always allowed.
  if (input.subscribed && issue.state === 'deleted') {
    throw new SurfaceError('CONFLICT', 'This issue is deleted. Restore it to subscribe to it.');
  }
  const [row] = await ctx.tx
    .select({ id: subscriptions.id, active: subscriptions.active })
    .from(subscriptions)
    .where(and(eq(subscriptions.userId, userId), eq(subscriptions.issueId, issue.id)));
  if (isSubscribed(row, issue, userId) !== input.subscribed) {
    if (row === undefined) {
      await ctx.repo.insert('Subscription', {
        id: subscriptionId(issue.id, userId),
        userId,
        issueId: issue.id,
        reason: 'manual',
        active: input.subscribed,
      });
    } else {
      await ctx.repo.update('Subscription', row.id, { active: input.subscribed });
    }
  }
  return { issue: issue.id, subscribed: input.subscribed };
});
