/**
 * The `notification-prune` job (SPEC-040 §5.2): daily, `notification.prune` for each user who has
 * something to delete, one transaction per user (`daily-batch.ts` has the batches and catch-up).
 */
import { NOTIFICATION_RETENTION_DAYS, NOTIFICATION_ROW_LIMIT, systemActor } from '@surface/domain';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from '../db/pool.js';
import type { Executor } from '../executor/execute.js';
import { runDailyBatch, type DailyJob, type ItemOutcome } from './daily-batch.js';

export interface NotificationPruneDb {
  /** Users with rows to prune at `now`, by id, after `after`. */
  due(now: Date, after: string | undefined, limit: number): Promise<readonly string[]>;
}

export function pgNotificationPruneDb(pool: Pool): NotificationPruneDb {
  const db = drizzle({ client: pool, casing: 'snake_case' });
  return {
    async due(now, after, limit) {
      const horizon = new Date(now.getTime() - NOTIFICATION_RETENTION_DAYS * 86_400_000);
      const { rows } = await db.execute<{ userId: string }>(sql`
        SELECT user_id AS "userId"
          FROM notifications
         ${after === undefined ? sql`` : sql`WHERE user_id > ${after}::uuid`}
         GROUP BY user_id
        HAVING count(*) > ${NOTIFICATION_ROW_LIMIT}
            OR bool_or(read_at < ${horizon.toISOString()}::timestamptz)
         ORDER BY user_id
         LIMIT ${limit}`);
      return rows.map((row) => row.userId);
    },
  };
}

export function notificationPruneJob(
  schedule: DailyJob['schedule'],
  deps: {
    readonly db: NotificationPruneDb;
    readonly executor: Pick<Executor, 'execute'>;
    readonly clock: () => Date;
    readonly log: { warn(object: object, message: string): void };
  },
): DailyJob {
  return {
    schedule,
    run(signal) {
      const now = deps.clock();
      return runDailyBatch<string>(
        {
          select: (after, limit) => deps.db.due(now, after, limit),
          async handle(user): Promise<ItemOutcome> {
            const result = await deps.executor.execute(
              'notification.prune',
              { user },
              systemActor(),
            );
            if (result.ok) return 'done';
            deps.log.warn({ userId: user, code: result.error.code }, 'notification prune failed');
            return 'failed';
          },
        },
        signal ? { signal } : {},
      );
    },
  };
}
