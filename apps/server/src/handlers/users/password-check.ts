// The current-password check that `user.changePassword` and `apiKey.create` share (SPEC-060 §6.1,
// Q9, AC-23; moved out of `change-password.ts` in PLAN-060 S3b with no change of behaviour). It
// has two steps because a caller may take a lock between them:
//
//   1. `reservePasswordCheck`: records the attempt on the sign-in lockout's own connection, or
//      refuses when the account is locked. Call it **before any lock**, so no caller holds a
//      lock while it waits for a pool connection.
//   2. `checkCurrentPassword`: reads the credentials row `FOR UPDATE` and checks the password,
//      then forgets the attempt. A wrong password counts against the lockout.
//
// A refusal rolls the operation back, and `ctx.audit` lines with it, so the refusals are written
// at once through `audit(ctx.log, …)` (SPEC-001 §10; S9 security review L4) and stored after the
// rollback through `ctx.storeRefusal` (SPEC-071 §4.4), with the caller's
// own method and wording, so a refused key creation never reads as a password change. Nothing
// here logs or returns the password.
import { eq } from 'drizzle-orm';
import { accountKey } from '../../auth/attempts.js';
import { audit, type AuditFields } from '../../auth/audit.js';
import { verifyPassword } from '../../auth/password.js';
import { userCredentials } from '../../db/schema/index.js';
import type { HandlerContext } from '../../executor/context.js';
import { SurfaceError } from '../../executor/errors.js';

export const WRONG_CURRENT_PASSWORD = 'Your current password is not right. Check it and try again.';

/** What the password is checked for: the `method` of a refusal's audit line. */
export type PasswordCheckMethod = 'password_change' | 'api_key_create';

const REFUSED: Record<PasswordCheckMethod, Record<'incorrect' | 'locked', string>> = {
  password_change: {
    locked: 'password change refused: too many attempts',
    incorrect: 'password change refused: wrong current password',
  },
  api_key_create: {
    locked: 'api key creation refused: too many attempts',
    incorrect: 'api key creation refused: wrong current password',
  },
};

/** What `reservePasswordCheck` hands to `checkCurrentPassword`. */
export interface PasswordCheck {
  readonly userId: string;
  readonly method: PasswordCheckMethod;
  readonly key: string;
  readonly attempt: readonly number[];
}

type CheckContext = Pick<
  HandlerContext,
  'actor' | 'attempts' | 'log' | 'now' | 'storeRefusal' | 'tx'
>;

function refused(
  ctx: Pick<CheckContext, 'actor' | 'log' | 'storeRefusal'>,
  userId: string,
  method: PasswordCheckMethod,
  reason: 'incorrect' | 'locked',
  retryAfter?: number,
): void {
  const fields: AuditFields = {
    userId,
    ...(ctx.actor.sessionId === undefined ? {} : { sessionId: ctx.actor.sessionId }),
    method,
    reason,
    ...(retryAfter === undefined ? {} : { retryAfter }),
  };
  audit(ctx.log, 'auth.login_failed', fields, REFUSED[method][reason]);
  ctx.storeRefusal?.('auth.login_failed', fields, REFUSED[method][reason]);
}

/**
 * A wrong current password counts as a failed sign-in of the account (AC-6, S6 review), so a
 * stolen session can't guess the password here once sign-in would lock. Reserved before the
 * check, on its own connection: the refusal rolls this transaction back, the attempt stays. The
 * input schema has already run, so a bad new value never counts as a guess. The reservation takes
 * a second pool connection while this transaction holds one: as many checks at once as the pool
 * has connections would wait on each other, unlikely at our size.
 */
export async function reservePasswordCheck(
  ctx: CheckContext,
  userId: string,
  email: string,
  method: PasswordCheckMethod = 'password_change',
): Promise<PasswordCheck> {
  const key = accountKey(email);
  const reservation = await ctx.attempts.reserve([key], ctx.now());
  if (!reservation.ok) {
    refused(ctx, userId, method, 'locked', reservation.lockedForSeconds);
    const minutes = Math.ceil(reservation.lockedForSeconds / 60);
    throw new SurfaceError(
      'RATE_LIMITED',
      `Too many wrong passwords. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
      { retryAfter: reservation.lockedForSeconds },
    );
  }
  return { userId, method, key, attempt: reservation.attempt };
}

/** Throws `INVALID_INPUT` on `currentPassword` when it is wrong. */
export async function checkCurrentPassword(
  ctx: CheckContext,
  check: PasswordCheck,
  currentPassword: string,
): Promise<void> {
  const { userId } = check;
  // Locked, so two checks at once can't each pass against the old password.
  const [credentials] = await ctx.tx
    .select({ passwordHash: userCredentials.passwordHash })
    .from(userCredentials)
    .where(eq(userCredentials.userId, userId))
    .for('update');
  if (
    credentials === undefined ||
    !(await verifyPassword(credentials.passwordHash, currentPassword))
  ) {
    refused(ctx, userId, check.method, 'incorrect');
    throw new SurfaceError('INVALID_INPUT', WRONG_CURRENT_PASSWORD, {
      issues: [{ path: ['currentPassword'], message: WRONG_CURRENT_PASSWORD }],
    });
  }
  // Like a successful sign-in: forgets this attempt and the account's earlier failures.
  await ctx.attempts.succeeded(check.attempt, check.key);
}
