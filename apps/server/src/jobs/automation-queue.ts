/**
 * The producer side of the `issue-automations` queue (SPEC-030 §4.3, ADR-0037). A status change
 * queues the issue on its own transaction's connection, so the job exists only if the change
 * commits. The job itself is `issue-automations.ts`, kept apart so the executor doesn't import it.
 */
import type { PgBoss } from 'pg-boss';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import type { JobSender } from '../mail/job.js';

export const AUTOMATION_QUEUE = {
  name: 'issue-automations',
  retryLimit: 5,
  retryDelay: 10,
  retryBackoff: true,
  expireInSeconds: 5 * 60,
} as const;

/** Every role that serves mutations queues, `web` included, so every role makes the queue. */
export async function createAutomationQueue(boss: Pick<PgBoss, 'createQueue'>): Promise<void> {
  const { name, ...options } = AUTOMATION_QUEUE;
  await boss.createQueue(name, options);
}

export const AutomationPayload = z.object({ issueId: z.uuid() });

export interface AutomationOutbox {
  enqueue(client: PoolClient, issueId: string): Promise<void>;
  /** One job per issue, in one insert. */
  enqueueMany(client: PoolClient, issueIds: readonly string[]): Promise<void>;
}

export function automationOutbox(
  sender: () => (JobSender & Pick<PgBoss, 'insert'>) | undefined,
): AutomationOutbox {
  const started = () => {
    const boss = sender();
    if (boss === undefined) throw new Error('The automations queue has not started yet');
    return boss;
  };
  return {
    async enqueueMany(client, issueIds) {
      if (issueIds.length === 0) return;
      await started().insert(
        AUTOMATION_QUEUE.name,
        issueIds.map((issueId) => ({ data: AutomationPayload.parse({ issueId }) })),
        { db: { executeSql: (text, values) => client.query(text, values) } },
      );
    },
    async enqueue(client, issueId) {
      const boss = started();
      await boss.send(AUTOMATION_QUEUE.name, AutomationPayload.parse({ issueId }), {
        db: { executeSql: (text, values) => client.query(text, values) },
      });
    },
  };
}

/** Queues nothing: for executors built without a job queue (tests). */
export const NO_AUTOMATIONS: AutomationOutbox = {
  enqueue: () => Promise.resolve(),
  enqueueMany: () => Promise.resolve(),
};
