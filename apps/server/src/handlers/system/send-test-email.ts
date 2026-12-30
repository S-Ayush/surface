// `system.sendTestEmail` (SPEC-072 §6, AC-12): a test email to the caller's own address, queued
// on this transaction with a sealed payload like every other mail. No events: nothing changes.
import { systemSendTestEmail } from '@surface/operations';
import { handler } from '../../executor/context.js';
import { SurfaceError } from '../../executor/errors.js';
import { actorUserId } from '../teams/shared.js';

export const EMAIL_NOT_SET_UP = "Email isn't set up. Set SMTP_URL and restart.";

export default handler(systemSendTestEmail, async (ctx) => {
  const userId = actorUserId(ctx, 'send a test email');
  if (!ctx.system.emailConfigured) throw new SurfaceError('CONFLICT', EMAIL_NOT_SET_UP);
  const to = await ctx.system.recipient(userId);
  if (!to) throw new SurfaceError('NOT_FOUND', 'Your account wasn’t found. Sign in again.');
  if (ctx.publicUrl === undefined) throw new Error('A test email needs the executor’s publicUrl');

  const wait = await ctx.system.countTestEmail(userId, ctx.now());
  if (wait !== undefined) {
    const minutes = Math.ceil(wait / 60);
    throw new SurfaceError(
      'RATE_LIMITED',
      `You can send 5 test emails an hour. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
      { retryAfter: wait },
    );
  }
  const queued = await ctx.enqueueEmail({
    template: 'test',
    to: to.email,
    workspaceName: to.workspaceName,
    link: new URL('/settings/workspace/system', ctx.publicUrl).toString(),
  });
  if (!queued) throw new SurfaceError('CONFLICT', EMAIL_NOT_SET_UP);
  return { queued: true as const };
});
