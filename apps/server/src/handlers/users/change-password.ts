// `user.changePassword` (SPEC-001 §3.5, E10; PLAN-001 S6): after checking the current password,
// sets the new one and ends the user's other sessions; their sockets close with `4001` once the
// operation commits. This session stays signed in.
//
// With `revokeApiKeys` (SPEC-060 §4.5, §4.6, Q4; PLAN-060 S3a) it also revokes every API key of the
// user, in this transaction. The lock order is then SPEC-060 §4.6's: the user's row first
// (`FOR NO KEY UPDATE`), then the password row, then the keys. Without it nothing here changes: no
// user lock and no key is touched. The attempt is reserved before any lock, on its own connection.
//
// Either way, a successful change deletes the user's unused magic links (SPEC-001 E16), after the
// password row's `FOR UPDATE` and the password check. That lock is what makes a magic link in use
// (which holds the row `FOR SHARE`) and this change wait for each other, so no user lock is needed.
// It deletes the user's unused reset links too (E17); a reset takes the password row before its
// link row, so the two can't deadlock.
import { userChangePassword } from '@surface/operations';
import { eq } from 'drizzle-orm';
import { lockUserRow, revokeUserApiKeys, runOnTx } from '../../auth/api-keys.js';
import { accountKey } from '../../auth/attempts.js';
import { apiKeyRevokedLines, audit } from '../../auth/audit.js';
import { hashPassword, verifyPassword } from '../../auth/password.js';
import { userCredentials } from '../../db/schema/index.js';
import { handler } from '../../executor/context.js';
import { cancelMagicLinks, cancelResetLinks } from '../../mail/link-tokens.js';
import { SurfaceError } from '../../executor/errors.js';
import { actorUserId } from './self.js';

export const WRONG_CURRENT_PASSWORD = 'Your current password is not right. Check it and try again.';

export default handler(userChangePassword, async (ctx, input) => {
  const userId = actorUserId(ctx);
  const user = await ctx.query.get('User', userId);
  if (user === undefined) throw new SurfaceError('NOT_FOUND', 'Your account no longer exists.');
  // A wrong current password counts as a failed sign-in of the account (AC-6, S6 review), so a
  // stolen session can't guess the password here once sign-in would lock. Reserved before the
  // check, on its own connection: the refusal rolls this transaction back, the attempt stays.
  // The input schema has already run, so a bad new password never counts as a guess.
  // The reservation takes a second pool connection while this transaction holds one: as many
  // checks at once as the pool has connections would wait on each other, unlikely at our size.
  const key = accountKey(user.email);
  const reservation = await ctx.attempts.reserve([key], ctx.now());
  // A refusal rolls the operation back, and `ctx.audit` lines with it, so these are written at once
  // (SPEC-001 §10; S9 security review L4): a stolen session's guesses leave a trace.
  const refused = (reason: 'incorrect' | 'locked', retryAfter?: number) =>
    audit(
      ctx.log,
      'auth.login_failed',
      {
        userId,
        ...(ctx.actor.sessionId === undefined ? {} : { sessionId: ctx.actor.sessionId }),
        method: 'password_change',
        reason,
        ...(retryAfter === undefined ? {} : { retryAfter }),
      },
      reason === 'locked'
        ? 'password change refused: too many attempts'
        : 'password change refused: wrong current password',
    );
  if (!reservation.ok) {
    refused('locked', reservation.lockedForSeconds);
    const minutes = Math.ceil(reservation.lockedForSeconds / 60);
    throw new SurfaceError(
      'RATE_LIMITED',
      `Too many wrong passwords. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
      { retryAfter: reservation.lockedForSeconds },
    );
  }
  // SPEC-060 §4.6 rule 1: when keys are revoked, the user's row is locked **first**, before the
  // password row, as a reset does. Then a key created under that lock is seen by the revoke below,
  // and one that waits for it is created after. Never taken when keys are left alone.
  const revokeKeys = input.revokeApiKeys === true;
  if (revokeKeys && !(await lockUserRow(runOnTx(ctx.tx), userId))) {
    throw new SurfaceError('NOT_FOUND', 'Your account no longer exists.');
  }
  // Locked, so two changes at once can't each pass the check against the old password.
  const [credentials] = await ctx.tx
    .select({ passwordHash: userCredentials.passwordHash })
    .from(userCredentials)
    .where(eq(userCredentials.userId, userId))
    .for('update');
  if (
    credentials === undefined ||
    !(await verifyPassword(credentials.passwordHash, input.currentPassword))
  ) {
    refused('incorrect');
    throw new SurfaceError('INVALID_INPUT', WRONG_CURRENT_PASSWORD, {
      issues: [{ path: ['currentPassword'], message: WRONG_CURRENT_PASSWORD }],
    });
  }
  // Like a successful sign-in: forgets this attempt and the account's earlier failures.
  await ctx.attempts.succeeded(reservation.attempt, key);
  const passwordHash = await hashPassword(input.newPassword);
  await ctx.tx
    .update(userCredentials)
    .set({ passwordHash, updatedAt: ctx.now() })
    .where(eq(userCredentials.userId, userId));
  const sessionId = ctx.actor.sessionId;
  // E10. An actor without a session (an API key, M6) keeps none.
  const endedSessions = await ctx.closeSessions(
    userId,
    sessionId === undefined ? { all: true } : { except: sessionId },
  );
  // SPEC-001 E16: unused login links stop working, whether or not keys are revoked. After the
  // password row's lock and the check above, so a link in use (which holds that row `FOR SHARE`)
  // has finished and its session is ended by the statement before this one, or it is still waiting
  // and finds its link gone. No user lock is taken for this when keys are left alone.
  await cancelMagicLinks(runOnTx(ctx.tx), userId);
  // SPEC-001 E17: and unused reset links, an Admin's included.
  await cancelResetLinks(runOnTx(ctx.tx), userId);
  // SPEC-001 §10: ids only, never a password.
  ctx.audit('auth.password_changed', { userId }, 'password changed');
  if (revokeKeys) {
    // The owner revoked them, so `revoked_by_id` is the owner (SPEC-060 §4.1). A new statement
    // after the lock, so it sees every key committed under the lock before this one got it.
    const revoked = await revokeUserApiKeys(runOnTx(ctx.tx), userId, {
      at: ctx.now(),
      revokedById: userId,
    });
    for (const line of apiKeyRevokedLines(revoked, {
      reason: 'password_change',
      actorId: userId,
    })) {
      ctx.audit(line.event, line.fields, line.message);
    }
  }
  return { endedSessions };
});
