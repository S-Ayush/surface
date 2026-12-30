// `notification.markAllRead` (SPEC-040 §6): unsnoozed rows only.
import { notificationMarkAllRead } from '@surface/operations';
import { and, isNull } from 'drizzle-orm';
import { notifications } from '../../db/schema/index.js';
import { handler } from '../../executor/context.js';
import { awake, lockRows } from './shared.js';

export default handler(notificationMarkAllRead, async (ctx) => {
  const now = ctx.now();
  const ids = await lockRows(ctx, and(isNull(notifications.readAt), awake(now)));
  if (ids.length > 0) {
    await ctx.repo.updateWhere('Notification', ids, { readAt: now }, { touchUpdatedAt: true });
  }
  return { count: ids.length };
});
