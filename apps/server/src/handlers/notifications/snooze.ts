// `notification.snooze` (SPEC-040 §4.5, §6). Another user's id answers as an unknown one (AC-10).
import { snoozeProblem } from '@surface/domain';
import { notificationSnooze } from '@surface/operations';
import { handler } from '../../executor/context.js';
import { SurfaceError } from '../../executor/errors.js';
import { idIn, lockRows } from './shared.js';

export const NOTIFICATION_NOT_FOUND = 'Notification not found. Reload your inbox.';

export default handler(notificationSnooze, async (ctx, input) => {
  const now = ctx.now();
  if (input.until !== null) {
    const problem = snoozeProblem(input.until, now);
    if (problem !== undefined) {
      throw new SurfaceError('INVALID_INPUT', problem, {
        issues: [{ path: ['until'], message: problem }],
      });
    }
  }
  const [id] = await lockRows(ctx, idIn([input.notification]));
  if (id === undefined) throw new SurfaceError('NOT_FOUND', NOTIFICATION_NOT_FOUND);
  await ctx.repo.update(
    'Notification',
    id,
    input.until === null
      ? { snoozedUntil: null }
      : { snoozedUntil: new Date(input.until), readAt: null },
  );
  return {};
});
