// `notification.markRead` (SPEC-040 §6): ids that aren't the actor's rows are skipped.
import { notificationMarkRead } from '@surface/operations';
import { and, isNotNull, isNull } from 'drizzle-orm';
import { notifications } from '../../db/schema/index.js';
import { handler } from '../../executor/context.js';
import { idIn, lockRows } from './shared.js';

export default handler(notificationMarkRead, async (ctx, input) => {
  // Only the rows whose state changes, so a repeat writes nothing.
  const change = input.read ? isNull(notifications.readAt) : isNotNull(notifications.readAt);
  const ids = await lockRows(ctx, and(idIn(input.notifications), change));
  if (ids.length > 0) {
    await ctx.repo.updateWhere(
      'Notification',
      ids,
      { readAt: input.read ? ctx.now() : null },
      { touchUpdatedAt: true },
    );
  }
  return {};
});
