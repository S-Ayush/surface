/**
 * The producer side of the `notification-fanout` queue (SPEC-040 §5.2). The executor queues the
 * ids of the events that can notify on the operation's own connection, so a job exists only if the
 * change commits. The worker is `notification-fanout.ts`, kept apart so the executor doesn't
 * import it.
 */
import type { PgBoss } from 'pg-boss';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import type { JobSender } from '../mail/job.js';

export const NOTIFICATION_QUEUE = {
  name: 'notification-fanout',
  retryLimit: 5,
  retryDelay: 10,
  retryBackoff: true,
  expireInSeconds: 5 * 60,
} as const;

export const NOTIFICATION_EVENTS_PER_JOB = 100;

/** Every role that serves mutations queues, so every role makes the queue. */
export async function createNotificationQueue(boss: Pick<PgBoss, 'createQueue'>): Promise<void> {
  const { name, ...options } = NOTIFICATION_QUEUE;
  await boss.createQueue(name, options);
}

/** Ids only: the worker reads the events, and no content is stored in the job. */
export const NotificationPayload = z.object({
  events: z.array(z.uuid()).min(1).max(NOTIFICATION_EVENTS_PER_JOB),
});

export interface NotificationOutbox {
  enqueue(client: PoolClient, eventIds: readonly string[]): Promise<void>;
}

export function notificationOutbox(
  sender: () => (JobSender & Pick<PgBoss, 'insert'>) | undefined,
): NotificationOutbox {
  return {
    async enqueue(client, eventIds) {
      if (eventIds.length === 0) return;
      const boss = sender();
      if (boss === undefined) throw new Error('The notifications queue has not started yet');
      const jobs = [];
      for (let at = 0; at < eventIds.length; at += NOTIFICATION_EVENTS_PER_JOB) {
        const events = eventIds.slice(at, at + NOTIFICATION_EVENTS_PER_JOB);
        jobs.push({ data: NotificationPayload.parse({ events }) });
      }
      await boss.insert(NOTIFICATION_QUEUE.name, jobs, {
        db: { executeSql: (text, values) => client.query(text, values) },
      });
    },
  };
}

/** Queues nothing: for executors built without a job queue (tests). */
export const NO_NOTIFICATIONS: NotificationOutbox = { enqueue: () => Promise.resolve() };
