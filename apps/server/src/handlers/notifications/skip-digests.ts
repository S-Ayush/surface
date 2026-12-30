// `notification.skipDigests` (SPEC-040 §6.1): digest clocks move to now, so that nothing from before
// is emailed later: everyone's while there is no SMTP, and a deactivated user's on every run, so
// coming back (M7, or a restore) sends no backlog. A server-only table: no sync log.
import { notificationSkipDigests } from '@surface/operations';
import { eq, inArray } from 'drizzle-orm';
import { notificationEmailState, users } from '../../db/schema/index.js';
import { handler } from '../../executor/context.js';

export default handler(notificationSkipDigests, async (ctx, input) => {
  const inactive = ctx.tx.select({ id: users.id }).from(users).where(eq(users.active, false));
  const moved = await ctx.tx
    .update(notificationEmailState)
    .set({ lastDigestAt: ctx.now() })
    .where(input.inactiveOnly ? inArray(notificationEmailState.userId, inactive) : undefined)
    .returning({ userId: notificationEmailState.userId });
  return { users: moved.length };
});
