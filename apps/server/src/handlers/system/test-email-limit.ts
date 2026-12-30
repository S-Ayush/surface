/**
 * "At most 5 an hour per person" (SPEC-072 §6). Counted in `system_status`, so a restart or another
 * replica sees it.
 */
import { z } from 'zod';
import type { Queryable } from '../../db/pool.js';

export const TEST_EMAILS_PER_HOUR = 5;
const HOUR = 60 * 60_000;

const Sent = z.object({ at: z.array(z.number()) });

/** The times kept after one more request, or how long until one is allowed again. */
export function nextTestEmail(
  previous: readonly number[],
  now: number,
): { allowed: true; at: number[] } | { allowed: false; retryAfterSeconds: number } {
  const recent = previous.filter((at) => at > now - HOUR).sort((a, b) => a - b);
  const oldest = recent[recent.length - TEST_EMAILS_PER_HOUR];
  if (oldest !== undefined) {
    return { allowed: false, retryAfterSeconds: Math.ceil((oldest + HOUR - now) / 1000) };
  }
  return { allowed: true, at: [...recent, now] };
}

/**
 * On the operation's own transaction: the row stays locked until it commits, so two requests at
 * once count each other, and a request that is refused or fails afterwards is not counted.
 */
export async function allowTestEmail(
  db: Queryable,
  userId: string,
  now: Date,
): Promise<number | undefined> {
  const key = `testEmail:${userId}`;
  await db.query(
    `INSERT INTO system_status (key, value) VALUES ($1, '{"at":[]}') ON CONFLICT (key) DO NOTHING`,
    [key],
  );
  const { rows } = await db.query<{ value: unknown }>(
    'SELECT value FROM system_status WHERE key = $1 FOR UPDATE',
    [key],
  );
  const sent = Sent.safeParse(rows[0]?.value);
  const next = nextTestEmail(sent.success ? sent.data.at : [], now.getTime());
  if (!next.allowed) return next.retryAfterSeconds;
  await db.query('UPDATE system_status SET value = $2, updated_at = now() WHERE key = $1', [
    key,
    JSON.stringify({ at: next.at }),
  ]);
  return undefined;
}
