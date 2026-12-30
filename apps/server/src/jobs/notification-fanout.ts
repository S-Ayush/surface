/**
 * The `notification-fanout` worker (SPEC-040 §5.2): runs `notification.fanOut` as the system actor,
 * one transaction per event. A failed event fails the batch after the others have run; on the retry
 * the finished ones do nothing (`notified_at`), so none is lost or written twice.
 */
import { systemActor } from '@surface/domain';
import type { Executor } from '../executor/execute.js';
import { NotificationPayload } from './notification-queue.js';

/**
 * How the queue is read: many jobs a poll, and on again at once while a poll comes back full, so a
 * row arrives within the 3 s of SPEC-040 §10 while edits keep coming.
 */
export const NOTIFICATION_WORK = {
  pollingIntervalSeconds: 1,
  batchSize: 20,
  burstWhenBatchFull: true,
} as const;

export function notificationFanOutHandler(deps: {
  readonly executor: Pick<Executor, 'execute'>;
  readonly log: { warn(object: object, message: string): void };
}) {
  return async (jobs: readonly { readonly data: unknown }[]): Promise<void> => {
    let failed: string | undefined;
    let failures = 0;
    let total = 0;
    for (const job of jobs) {
      const payload = NotificationPayload.safeParse(job.data);
      if (!payload.success) {
        deps.log.warn({}, 'notification job has no event ids');
        continue;
      }
      for (const event of payload.data.events) {
        total += 1;
        try {
          const result = await deps.executor.execute(
            'notification.fanOut',
            { event },
            systemActor(),
          );
          if (result.ok) continue;
          failed = result.error.code;
        } catch {
          failed = 'INTERNAL';
        }
        failures += 1;
      }
    }
    if (failed !== undefined) {
      throw new Error(`notification.fanOut failed with ${failed} for ${failures} of ${total}`);
    }
  };
}
