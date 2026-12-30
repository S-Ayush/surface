// `notification.delete` (SPEC-040 §6): a hard delete; ids that aren't the actor's are skipped.
import { notificationDelete } from '@surface/operations';
import { handler } from '../../executor/context.js';
import { idIn, lockRows } from './shared.js';

export default handler(notificationDelete, async (ctx, input) => {
  const ids = await lockRows(ctx, idIn(input.notifications));
  if (ids.length > 0) await ctx.repo.deleteWhere('Notification', 'id', ids);
  return {};
});
