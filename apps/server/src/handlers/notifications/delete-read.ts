// `notification.deleteRead` (SPEC-040 §6): read rows that aren't snoozed.
import { notificationDeleteRead } from '@surface/operations';
import { and, isNotNull } from 'drizzle-orm';
import { notifications } from '../../db/schema/index.js';
import { handler } from '../../executor/context.js';
import { awake, lockRows } from './shared.js';

export default handler(notificationDeleteRead, async (ctx) => {
  const ids = await lockRows(ctx, and(isNotNull(notifications.readAt), awake(ctx.now())));
  if (ids.length > 0) await ctx.repo.deleteWhere('Notification', 'id', ids);
  return { count: ids.length };
});
