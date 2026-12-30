import { NOTIFICATION_QUEUE } from '../src/jobs/notification-queue.js';
import { AUTOMATION_QUEUE } from '../src/jobs/automation-queue.js';
// PLAN-001 S4 wiring (session E's handoff): which queues and workers each role runs, and the
// outboxes that routes and handlers queue email and previews (PLAN-014 S4b) through. Against a recording pg-boss stand-in; the
// real queue is covered by `jobs.int.test.ts` and E's checks by hand (PLAN-001 S4 As built).
import type { PoolClient } from 'pg';
import { pino } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import type { Pool } from '../src/db/pool.js';
import { memoryBlobStore } from '../src/files/blob-store.js';
import { emailOutbox, NO_EMAIL } from '../src/jobs/email.js';
import { QUEUES, registerJobs, type JobQueue } from '../src/jobs/index.js';
import { NO_PREVIEWS, PREVIEW_QUEUE, previewOutbox } from '../src/jobs/preview-queue.js';
import { EMAIL_QUEUE, type EmailJob, type JobSender } from '../src/mail/job.js';

const SECRET = 'a'.repeat(64);
const MAIL = {
  smtp: { url: 'smtp://mail.example.com:587', from: 'Surface <surface@example.com>' },
  sessionSecret: SECRET,
};
const EMAIL: EmailJob = {
  template: 'magicLink',
  to: 'ada@example.com',
  workspaceName: 'Acme',
  link: 'https://surface.example.com/auth/magic?token=magic-token-5f0c2a9e7b1d4c3a',
};

/** A pg-boss batch handler, as `registerJobs` passes it to `work`. */
function isWorker(value: unknown): value is (jobs: readonly object[]) => Promise<unknown> {
  return typeof value === 'function';
}

/** Records what a role sets up on pg-boss. */
function recordingQueue() {
  const created: string[] = [];
  const scheduled: string[] = [];
  const workers: string[] = [];
  const queue: JobQueue = {
    createQueue: vi.fn((name: string) => {
      created.push(name);
      return Promise.resolve();
    }),
    schedule: vi.fn((name: string) => {
      scheduled.push(name);
      return Promise.resolve();
    }),
    work: vi.fn((name: string) => {
      workers.push(name);
      return Promise.resolve(`worker-${name}`);
    }),
    offWork: vi.fn(() => Promise.resolve()),
    send: vi.fn(() => Promise.resolve('job-1')),
    // No completed runs: the daily jobs catch up (PLAN-015 S2).
    findJobs: vi.fn(() => Promise.resolve([])),
  };
  return { queue, created, scheduled, workers };
}

const base = {
  pool: {} as Pool,
  blobs: memoryBlobStore(),
  executor: { execute: () => Promise.reject(new Error('no operation runs here')) },
  log: pino({ level: 'silent' }),
};
// The scheduled jobs every working role runs: the prunes, the file jobs (PLAN-014 S3) and the
// trash purge (PLAN-015 S2).
const PRUNES = [
  QUEUES.idempotencyPrune.name,
  QUEUES.syncLogPrune.name,
  QUEUES.filesCleanup.name,
  QUEUES.filesSweep.name,
  QUEUES.trashPurge.name,
  QUEUES.autoArchive.name,
  QUEUES.autoClose.name,
  QUEUES.cyclesTick.name,
  QUEUES.auditPrune.name,
  QUEUES.notificationPrune.name,
];

describe('registerJobs', () => {
  it('takes notification events in batches, without waiting while more are queued', async () => {
    const r = recordingQueue();
    await registerJobs(r.queue, base);
    const call = vi
      .mocked(r.queue.work)
      .mock.calls.find(([name]) => name === NOTIFICATION_QUEUE.name);
    const options = call?.[1] as { batchSize?: number; burstWhenBatchFull?: boolean };
    // SPEC-040 §10: a row within 3 s, also while edits keep coming. One job per poll is one a second.
    expect(options.batchSize).toBeGreaterThanOrEqual(20);
    expect(options.burstWhenBatchFull).toBe(true);
  });

  it('lets the web role queue email and previews without sending, making or running anything', async () => {
    const r = recordingQueue();
    await registerJobs(r.queue, { ...base, work: false, mail: MAIL });
    expect(r.created.sort()).toEqual(
      [EMAIL_QUEUE, PREVIEW_QUEUE.name, AUTOMATION_QUEUE.name, NOTIFICATION_QUEUE.name].sort(),
    );
    expect(r.workers).toEqual([]);
    expect(r.scheduled).toEqual([]);
  });

  it('lets the web role queue previews without SMTP (SPEC-014 §4.4: every role produces)', async () => {
    const r = recordingQueue();
    await registerJobs(r.queue, { ...base, work: false });
    expect(r.created).toEqual([PREVIEW_QUEUE.name, AUTOMATION_QUEUE.name, NOTIFICATION_QUEUE.name]);
    expect(r.workers).toEqual([]);
  });

  it('sends email where jobs run, next to the scheduled prunes and the preview worker', async () => {
    const r = recordingQueue();
    await registerJobs(r.queue, { ...base, mail: MAIL });
    expect(r.created).toContain(EMAIL_QUEUE);
    expect(r.workers.sort()).toEqual(
      [
        EMAIL_QUEUE,
        PREVIEW_QUEUE.name,
        AUTOMATION_QUEUE.name,
        NOTIFICATION_QUEUE.name,
        ...PRUNES,
        QUEUES.notificationDigest.name,
      ].sort(),
    );
    // SPEC-040 §6.1: the digest runs every 5 minutes, only with SMTP (and one run at a time).
    expect(r.scheduled.sort()).toEqual([...PRUNES, QUEUES.notificationDigest.name].sort());
    expect(r.queue.schedule).toHaveBeenCalledWith('notification-digest', '*/5 * * * *', null, {
      singletonKey: 'notification-digest',
    });
  });

  it('sends no digest without SMTP, but keeps moving the clocks (SPEC-040 §6.1)', async () => {
    const execute = vi.fn(() => Promise.resolve({ ok: true as const, result: {} }));
    const r = recordingQueue();
    await registerJobs(r.queue, { ...base, executor: { execute } });
    expect(r.created).not.toContain(EMAIL_QUEUE);
    const call = vi
      .mocked(r.queue.work)
      .mock.calls.find(([name]) => name === QUEUES.notificationDigest.name);
    const worker: unknown = call?.[2];
    if (!isWorker(worker)) throw new Error('no digest worker');
    await worker([]);
    expect(execute.mock.calls.map((c: unknown[]) => c.slice(0, 2))).toEqual([
      ['notification.skipDigests', {}],
    ]);
  });

  it('makes previews one per file at a time, on demand, with retries (SPEC-014 §4.4)', async () => {
    const r = recordingQueue();
    await registerJobs(r.queue, base);
    // `stately`: one queued and one running per `singletonKey` (the file id).
    expect(r.queue.createQueue).toHaveBeenCalledWith(PREVIEW_QUEUE.name, {
      policy: 'stately',
      retryLimit: 3,
      retryDelay: 30,
      retryBackoff: true,
      expireInSeconds: 600,
    });
    // Not scheduled: queued by `attachment.createFile`; polled often (a preview within 5 s, §10).
    expect(r.scheduled).not.toContain(PREVIEW_QUEUE.name);
    expect(r.queue.work).toHaveBeenCalledWith(
      PREVIEW_QUEUE.name,
      { pollingIntervalSeconds: 2, batchSize: 1 },
      expect.any(Function),
    );
  });

  it('hands one job’s data at a time to the preview job, whose payload check runs first', async () => {
    const r = recordingQueue();
    await registerJobs(r.queue, base);
    const call = vi.mocked(r.queue.work).mock.calls.find(([name]) => name === PREVIEW_QUEUE.name);
    const worker: unknown = call?.[2];
    if (!isWorker(worker)) throw new Error('no preview worker');
    // An empty batch, and a payload without a file id: nothing runs, nothing reaches the pool.
    await expect(worker([])).resolves.toBeUndefined();
    await expect(worker([{ id: 'job-1', data: { file: 'x' } }])).resolves.toBeUndefined();
  });

  it('runs the file jobs one at a time across replicas (ADR-0024)', async () => {
    const r = recordingQueue();
    await registerJobs(r.queue, base);
    for (const queue of [QUEUES.filesCleanup, QUEUES.filesSweep]) {
      expect(r.queue.createQueue).toHaveBeenCalledWith(queue.name, {
        policy: 'exclusive',
        expireInSeconds: queue.expireInSeconds,
      });
      expect(r.queue.schedule).toHaveBeenCalledWith(queue.name, queue.cron, null, {
        singletonKey: queue.name,
      });
    }
    expect(QUEUES.filesCleanup.cron).toBe('23 * * * *'); // hourly
    expect(QUEUES.filesSweep.cron).toBe('53 4 * * *'); // daily
    // A stuck run expires, so the exclusive queue takes the next one.
    expect(QUEUES.filesCleanup.expireInSeconds).toBe(30 * 60);
    expect(QUEUES.filesSweep.expireInSeconds).toBe(2 * 60 * 60);
  });

  it('has no email queue or worker without SMTP', async () => {
    const r = recordingQueue();
    await registerJobs(r.queue, base);
    expect(r.created).not.toContain(EMAIL_QUEUE);
    expect(r.workers.sort()).toEqual(
      [
        PREVIEW_QUEUE.name,
        AUTOMATION_QUEUE.name,
        NOTIFICATION_QUEUE.name,
        // Only to move the digest clocks (SPEC-040 §6.1).
        QUEUES.notificationDigest.name,
        ...PRUNES,
      ].sort(),
    );
  });
});

describe('previewOutbox (SPEC-014 §4.4)', () => {
  it('queues the file’s preview on the caller’s connection, keyed by the file id', async () => {
    const calls: unknown[][] = [];
    const sender: JobSender = {
      send: vi.fn((...args: unknown[]) => {
        calls.push(args);
        return Promise.resolve('job-1');
      }),
    };
    const query = vi.fn(() => Promise.resolve({ rows: [] }));
    const client = { query } as unknown as PoolClient;
    const fileId = '01940000-0000-7000-8000-00000000f11e';
    await previewOutbox(() => sender).enqueue(client, fileId);
    const [name, data, options] = calls[0] ?? [];
    expect([name, data]).toEqual([PREVIEW_QUEUE.name, { fileId }]);
    expect(options).toMatchObject({ singletonKey: fileId });
    // pg-boss runs its INSERT through `db`, the caller's connection: it commits with the claim.
    const db = (options as { db: { executeSql(t: string, v: unknown[]): unknown } }).db;
    await db.executeSql('INSERT …', [1]);
    expect(query).toHaveBeenCalledWith('INSERT …', [1]);
  });

  it('fails loudly before startup started the queue, and queues nothing without one', async () => {
    const query = vi.fn();
    const client = { query } as unknown as PoolClient;
    await expect(
      previewOutbox(() => undefined).enqueue(client, '01940000-0000-7000-8000-00000000f11e'),
    ).rejects.toThrow('has not started');
    await expect(NO_PREVIEWS.enqueue(client, 'x')).resolves.toBeUndefined();
    expect(query).not.toHaveBeenCalled();
  });
});

describe('emailOutbox', () => {
  /** Records `send` calls the way pg-boss receives them. */
  function fakeSender() {
    const calls: { name: string; data: unknown; options: unknown }[] = [];
    const sender: JobSender = {
      send: vi.fn((...args: unknown[]) => {
        const [name, data, options] = args;
        calls.push({ name: String(name), data, options });
        return Promise.resolve('job-1');
      }),
    };
    return { sender, calls };
  }

  it('queues a sealed email on the caller’s connection', async () => {
    const { sender, calls } = fakeSender();
    const query = vi.fn(() => Promise.resolve({ rows: [] }));
    const client = { query } as unknown as PoolClient;
    const outbox = emailOutbox({ enabled: true, sessionSecret: SECRET, sender: () => sender });

    await expect(outbox.enqueue(client, EMAIL)).resolves.toBe(true);
    expect(calls.map((c) => c.name)).toEqual([EMAIL_QUEUE]);
    // pg-boss runs its INSERT through `db`, which is the caller's connection.
    const db = (calls[0]?.options as { db: { executeSql(t: string, v: unknown[]): unknown } }).db;
    await db.executeSql('INSERT …', [1]);
    expect(query).toHaveBeenCalledWith('INSERT …', [1]);
    // Neither the address nor the link is readable in what the queue stores.
    expect(JSON.stringify(calls[0]?.data)).not.toMatch(/ada@example\.com|magic-token/);
  });

  it('queues nothing without SMTP, and says so', async () => {
    const { sender, calls } = fakeSender();
    const client = { query: vi.fn() } as unknown as PoolClient;
    const outbox = emailOutbox({ enabled: false, sessionSecret: SECRET, sender: () => sender });
    expect(outbox.enabled).toBe(false);
    await expect(outbox.enqueue(client, EMAIL)).resolves.toBe(false);
    await expect(NO_EMAIL.enqueue(client, EMAIL)).resolves.toBe(false);
    expect(calls).toEqual([]);
  });

  it('fails loudly if asked to queue before startup started the queue', async () => {
    const client = { query: vi.fn() } as unknown as PoolClient;
    const outbox = emailOutbox({ enabled: true, sessionSecret: SECRET, sender: () => undefined });
    await expect(outbox.enqueue(client, EMAIL)).rejects.toThrow('has not started');
  });
});
