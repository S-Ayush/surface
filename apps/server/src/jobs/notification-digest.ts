/**
 * The `notification-digest` job (SPEC-040 §6.1): every 5 minutes, with SMTP,
 * `notification.sendDigest` for each active user who wants email, one transaction per user; without
 * it, `notification.skipDigests`. Each run first moves the clocks of deactivated users.
 */
import { systemActor } from '@surface/domain';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from '../db/pool.js';
import type { Executor } from '../executor/execute.js';
import { runDailyBatch, type BatchCounts, type ItemOutcome } from './daily-batch.js';

export interface NotificationDigestDb {
  /**
   * Active users with email on who have something unread, or whose first run hasn't started their
   * clock yet, by id, after `after`. The operation checks everything again.
   */
  due(after: string | undefined, limit: number): Promise<readonly string[]>;
}

export function pgNotificationDigestDb(pool: Pool): NotificationDigestDb {
  const db = drizzle({ client: pool, casing: 'snake_case' });
  return {
    async due(after, limit) {
      const { rows } = await db.execute<{ userId: string }>(sql`
        SELECT u.id AS "userId"
          FROM users u
          LEFT JOIN user_preferences p ON p.id = u.id
         WHERE u.active
           AND coalesce(p.values #>> '{notifications,email,enabled}', 'true') <> 'false'
           AND (NOT EXISTS (SELECT 1 FROM notification_email_state s WHERE s.user_id = u.id)
                OR EXISTS (SELECT 1 FROM notifications n
                            WHERE n.user_id = u.id AND n.read_at IS NULL))
           ${after === undefined ? sql`` : sql`AND u.id > ${after}::uuid`}
         ORDER BY u.id
         LIMIT ${limit}`);
      return rows.map((row) => row.userId);
    },
  };
}

export function notificationDigestRun(deps: {
  readonly db: NotificationDigestDb;
  readonly executor: Pick<Executor, 'execute'>;
  readonly log: { warn(object: object, message: string): void };
}): () => Promise<BatchCounts> {
  const skipInactive = skipDigestsRun(deps, { inactiveOnly: true });
  return async () => {
    await skipInactive();
    return runDailyBatch<string>({
      select: (after, limit) => deps.db.due(after, limit),
      async handle(user): Promise<ItemOutcome> {
        const result = await deps.executor.execute(
          'notification.sendDigest',
          { user },
          systemActor(),
        );
        if (result.ok) return 'done';
        deps.log.warn({ userId: user, code: result.error.code }, 'email digest failed');
        return 'failed';
      },
    });
  };
}

export function skipDigestsRun(
  deps: {
    readonly executor: Pick<Executor, 'execute'>;
    readonly log: { warn(object: object, message: string): void };
  },
  input: { readonly inactiveOnly?: boolean } = {},
): () => Promise<void> {
  return async () => {
    const result = await deps.executor.execute('notification.skipDigests', input, systemActor());
    if (!result.ok) {
      deps.log.warn({ code: result.error.code }, 'email digest clocks not moved');
      return;
    }
    const { pending } = result.result as { pending?: number };
    if (pending !== undefined && pending > 0) {
      deps.log.warn(
        { people: pending },
        'SMTP is not set up here, so unread notifications will not be emailed. If other ' +
          'containers send email, give every one the same SMTP_URL and SMTP_FROM',
      );
    }
  };
}
