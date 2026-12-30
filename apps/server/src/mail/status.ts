/**
 * How the last email went, for the System page (SPEC-072 §6): when one was sent, when one failed
 * and a short code. Never an address or anything the SMTP server said.
 */
import { z } from 'zod';
import type { Pool } from '../db/pool.js';

export const EMAIL_STATUS_KEY = 'email';

export const EmailStatusSchema = z.object({
  lastSuccessAt: z.iso.datetime().optional(),
  lastFailureAt: z.iso.datetime().optional(),
  lastErrorCode: z.string().optional(),
});

export type EmailAttempt = { readonly ok: true } | { readonly ok: false; readonly code: string };

export type RecordEmail = (attempt: EmailAttempt) => Promise<void>;

/** Nodemailer's own codes look like `EAUTH`; anything else is not repeated. */
export const errorCodeOf = (code: string | undefined): string =>
  code !== undefined && /^[A-Z][A-Z0-9_]{0,31}$/.test(code) ? code : 'UNKNOWN';

export function recordEmailIn(
  pool: Pick<Pool, 'query'>,
  now: () => Date = () => new Date(),
): RecordEmail {
  return async (attempt) => {
    const at = now().toISOString();
    const value = attempt.ok
      ? { lastSuccessAt: at }
      : { lastFailureAt: at, lastErrorCode: errorCodeOf(attempt.code) };
    // Merged, so a success keeps the last failure and the other way round.
    await pool.query(
      `INSERT INTO system_status (key, value) VALUES ($1, $2)
       ON CONFLICT (key) DO UPDATE SET value = system_status.value || excluded.value, updated_at = now()`,
      [EMAIL_STATUS_KEY, JSON.stringify(value)],
    );
  };
}
