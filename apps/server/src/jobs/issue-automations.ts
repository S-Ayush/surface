/**
 * The `issue-automations` worker (SPEC-030 §4.3): runs `issue.automate` as the system actor for
 * the issue whose status changed. The operation re-reads everything under its locks, so a
 * duplicate or late job does nothing.
 */
import { systemActor } from '@surface/domain';
import type { Executor } from '../executor/execute.js';
import { AutomationPayload } from './automation-queue.js';

export function issueAutomationsHandler(deps: {
  readonly executor: Pick<Executor, 'execute'>;
  readonly log: { warn(object: object, message: string): void };
}) {
  return async (jobs: readonly { readonly data: unknown }[]): Promise<void> => {
    for (const job of jobs) {
      const payload = AutomationPayload.safeParse(job.data);
      if (!payload.success) {
        deps.log.warn({}, 'issue automation job has no issue id');
        continue;
      }
      const result = await deps.executor.execute(
        'issue.automate',
        { issue: payload.data.issueId },
        systemActor(),
      );
      if (result.ok) continue;
      // Purged since it was queued: nothing to do. Anything else is retried by pg-boss.
      if (result.error.code === 'NOT_FOUND') continue;
      throw new Error(`issue.automate failed with ${result.error.code}`);
    }
  };
}
