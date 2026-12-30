// `notification.skipDigests` (SPEC-040 §6.1): digest clocks move to now, so that nothing from before
// is emailed later: everyone's while there is no SMTP, and a deactivated user's on every run, so
// coming back (M7, or a restore) sends no backlog. A server-only table: no sync log.
import { notificationSkipDigests } from '@surface/operations';
import { and, eq, gt, inArray, isNull } from 'drizzle-orm';
import { notificationEmailState, notifications, users } from '../../db/schema/index.js';
import { handler } from '../../executor/context.js';

export default handler(notificationSkipDigests, async (ctx, input) => {
  // Whose unread rows this passes over, to warn about a worker that lacks the mail settings.
  const owed = input.inactiveOnly
    ? []
    : await ctx.tx
        .selectDistinct({ userId: notifications.userId })
        .from(notifications)
        .innerJoin(notificationEmailState, eq(notificationEmailState.userId, notifications.userId))
        .where(
          and(
            isNull(notifications.readAt),
            gt(notifications.lastEventAt, notificationEmailState.lastDigestAt),
          ),
        );
  const inactive = ctx.tx.select({ id: users.id }).from(users).where(eq(users.active, false));
  const moved = await ctx.tx
    .update(notificationEmailState)
    .set({ lastDigestAt: ctx.now() })
    .where(input.inactiveOnly ? inArray(notificationEmailState.userId, inactive) : undefined)
    .returning({ userId: notificationEmailState.userId });
  return { users: moved.length, pending: owed.length };
});
