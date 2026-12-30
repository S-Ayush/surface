/**
 * `notification.prune` (SPEC-040 §5.2; PLAN-040 S3): one user's rows that are past retention, by
 * the domain's rule, locked in id order.
 */
import { notificationsToPrune } from '@surface/domain';
import { notificationPrune } from '@surface/operations';
import { asc, eq } from 'drizzle-orm';
import { notifications } from '../../db/schema/index.js';
import { handler } from '../../executor/context.js';

export default handler(notificationPrune, async (ctx, input) => {
  const rows = await ctx.tx
    .select({
      id: notifications.id,
      readAt: notifications.readAt,
      lastEventAt: notifications.lastEventAt,
    })
    .from(notifications)
    .where(eq(notifications.userId, input.user))
    .orderBy(asc(notifications.id))
    .for('update');
  const gone = notificationsToPrune(
    rows.map((row) => ({
      id: row.id,
      readAt: row.readAt?.toISOString() ?? null,
      lastEventAt: row.lastEventAt.toISOString(),
    })),
    ctx.now(),
  );
  if (gone.length > 0) await ctx.repo.deleteWhere('Notification', 'id', gone);
  return { deleted: gone.length };
});
