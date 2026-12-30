// `notification.skipDigests` (SPEC-040 §6.1): while there is no SMTP, every digest clock moves to
// now, so setting email up later sends nothing from before. A server-only table: no sync log.
import { notificationSkipDigests } from '@surface/operations';
import { notificationEmailState } from '../../db/schema/index.js';
import { handler } from '../../executor/context.js';

export default handler(notificationSkipDigests, async (ctx) => {
  const moved = await ctx.tx
    .update(notificationEmailState)
    .set({ lastDigestAt: ctx.now() })
    .returning({ userId: notificationEmailState.userId });
  return { users: moved.length };
});
