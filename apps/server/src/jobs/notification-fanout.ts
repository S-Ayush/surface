/**
 * The `notification-fanout` worker (SPEC-040 §5.2): runs `notification.fanOut` as the system actor,
 * one transaction per event. A failed event fails the job after the others have run; on the retry
 * the finished ones do nothing (`notified_at`).
 */
import { systemActor } from '@surface/domain';
import type { Executor } from '../executor/execute.js';
import { NotificationPayload } from './notification-queue.js';

export function notificationFanOutHandler(deps: {
  readonly executor: Pick<Executor, 'execute'>;
  readonly log: { warn(object: object, message: string): void };
}) {
  return async (jobs: readonly { readonly data: unknown }[]): Promise<void> => {
    let failed: string | undefined;
    for (const job of jobs) {
      const payload = NotificationPayload.safeParse(job.data);
      if (!payload.success) {
        deps.log.warn({}, 'notification job has no event ids');
        continue;
      }
      for (const event of payload.data.events) {
        const result = await deps.executor.execute('notification.fanOut', { event }, systemActor());
        if (!result.ok) failed = result.error.code;
      }
    }
    if (failed !== undefined) throw new Error(`notification.fanOut failed with ${failed}`);
  };
}
