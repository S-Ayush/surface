/**
 * Background jobs on pg-boss (ADR-0010): a queue stored in Postgres, in its own `pgboss` schema,
 * which pg-boss creates and migrates itself under its own advisory lock. The `all` and `worker`
 * roles run the jobs (SPEC-004 §7). Every role starts it as a producer: the `web` role queues
 * previews (`attachment.createFile`, SPEC-014 §4.4) and, with SMTP configured, email (PLAN-001
 * S4). Every job is idempotent, except sending email (at least once).
 */
import { drizzle } from 'drizzle-orm/node-postgres';
import { PgBoss } from 'pg-boss';
import type { Logger } from 'pino';
import type { Registry } from 'prom-client';
import { withoutApplicationName, type Pool } from '../db/pool.js';
import { auditPruneJob } from '../audit/prune.js';
import { digestComposer } from '../handlers/notifications/digest-content.js';
import { pruneIdempotency } from '../executor/idempotency.js';
import { loggableError } from '../executor/log-error.js';
import type { Executor } from '../executor/execute.js';
import type { BlobStore } from '../files/blob-store.js';
import { pgFileDb } from '../files/bytes.js';
import { previewMaker, type LoadSharp } from '../files/image.js';
import { createEmailQueue, startEmailWorker } from '../mail/job.js';
import type { SmtpSettings } from '../mail/smtp.js';
import { recordEmailIn } from '../mail/status.js';
import { pruneSyncLog, SYNC_LOG_RETENTION_DAYS } from '../sync/repo.js';
import { registerDailyJob } from './daily-batch.js';
import { registerBackupJob, type BackupQueue } from './backup.js';
import { createBackup, type CreateBackupDeps } from '../backup/create.js';
import { backupHistory, removePartials, unlessBackingUp, withFiles } from '../backup/store.js';
import { autoArchiveJob, autoArchiveMetrics, pgAutoArchiveDb } from './auto-archive.js';
import { autoCloseJob, autoCloseMetrics, pgAutoCloseDb } from './auto-close.js';
import { cyclesTick, cycleTeams } from './cycles-tick.js';
import { fileJobs } from './files.js';
import { pgPreviewDb, previewJobHandler } from './files-preview.js';
import { AUTOMATION_QUEUE, createAutomationQueue } from './automation-queue.js';
import { issueAutomationsHandler } from './issue-automations.js';
import {
  notificationDigestRun,
  pgNotificationDigestDb,
  skipDigestsRun,
} from './notification-digest.js';
import { NOTIFICATION_WORK, notificationFanOutHandler } from './notification-fanout.js';
import { notificationPruneJob, pgNotificationPruneDb } from './notification-prune.js';
import { createNotificationQueue, NOTIFICATION_QUEUE } from './notification-queue.js';
import { createPreviewQueue, PREVIEW_QUEUE } from './preview-queue.js';
import { expireDocuments } from './document-expiry.js';
import { expireProjects } from './project-expiry.js';
import { pgTrashDb, trashPurgeJob, trashPurgeMetrics } from './trash-purge.js';

export const JOB_SCHEMA = 'pgboss';

/** Queue names and schedules (ADR-0024 lists the M1 queues). */
export const QUEUES = {
  /** Deletes `clientMutationId` results older than 24 h (SPEC-003 §9). */
  idempotencyPrune: { name: 'idempotency-prune', cron: '17 * * * *' },
  /** Deletes `sync_log` rows past retention (30 days); later clients resync (SPEC-002 §4.3). */
  syncLogPrune: { name: 'synclog-prune', cron: '41 3 * * *' },
  /** Deletes unneeded files and drains `blob_release` (SPEC-014 §4.6). */
  filesCleanup: { name: 'files-cleanup', cron: '23 * * * *', expireInSeconds: 30 * 60 },
  /** Removes bytes with no `files` row and stale temporary files (SPEC-014 §4.5 step 5). */
  // It reads every key on the volume: on a large one that takes a while. A run still going after
  // two hours is stuck; pg-boss expires it so the exclusive queue takes the next one.
  filesSweep: { name: 'files-sweep', cron: '53 4 * * *', expireInSeconds: 2 * 60 * 60 },
  /** Purges issues deleted 720 hours ago (SPEC-015 §6.3, D10): daily, with catch-up. */
  // pg-boss's default 15 minutes is too short: a full run is 5,000 purges, each its own
  // transaction of a few deletes (about 0.1 to 0.3 s), so 10 to 25 minutes. Two hours is several
  // full runs; a run still active then is stuck, and expiring it aborts its loop.
  trashPurge: { name: 'trash-purge', cron: '53 3 * * *', expireInSeconds: 2 * 60 * 60 },
  /** Archives closed issues past their team's period (SPEC-015 §6.3): daily, with catch-up. */
  autoArchive: { name: 'auto-archive', cron: '29 3 * * *', expireInSeconds: 2 * 60 * 60 },
  /** Closes stale issues in teams with auto-close on (SPEC-015 §6.3): daily, with catch-up. */
  autoClose: { name: 'auto-close', cron: '17 3 * * *', expireInSeconds: 2 * 60 * 60 },
  /** Closes, rolls over, activates and generates cycles (SPEC-032 §4.3, ADR-0037). */
  cyclesTick: { name: 'cycles-tick', cron: '*/5 * * * *', expireInSeconds: 30 * 60 },
  /** Deletes audit entries older than a year (SPEC-071 §4.5): daily, with catch-up. */
  auditPrune: { name: 'audit-prune', cron: '7 4 * * *' },
  /** Deletes old notifications (SPEC-040 §5.2): daily, with catch-up. */
  notificationPrune: { name: 'notification-prune', cron: '7 4 * * *', expireInSeconds: 60 * 60 },
  /** Emails what is unread (SPEC-040 §6.1); without SMTP, only moves the clocks. */
  notificationDigest: { name: 'notification-digest', cron: '*/5 * * * *', expireInSeconds: 5 * 60 },
} as const;

export interface Jobs {
  readonly boss: PgBoss;
  stop(): Promise<void>;
}

export interface JobOptions {
  readonly databaseUrl: string;
  /** The app's pool, which job handlers query. pg-boss keeps a small pool of its own. */
  readonly pool: Pool;
  /**
   * The uploads volume (`localBlobStore(uploadsDir(DATA_DIR))`), for the file jobs. A `worker`
   * replica mounts the same volume as the web process.
   */
  readonly blobs: BlobStore;
  /**
   * The app's executor: jobs that change synced state run operations through it as the system
   * actor (ADR-0024, CLAUDE.md rule 1), like `trash-purge`.
   */
  readonly executor: Pick<Executor, 'execute'>;
  /** The `/metrics` registry, when metrics are on: the jobs' counters and gauges go there. */
  readonly metrics?: Registry;
  /** The jobs' clock (tests pass a fake). */
  readonly clock?: () => Date;
  readonly log: Logger;
  /** Seconds between polls when a queue is idle (tests make it short). */
  readonly pollingIntervalSeconds?: number;
  /**
   * Run the scheduled jobs and the workers: the `all` and `worker` roles. The `web` role only
   * queues (previews, and email with SMTP), so it leaves this off and pg-boss's maintenance to
   * them.
   */
  readonly work?: boolean;
  /** Seconds between polls of the preview queue when idle. Default 2 (§10: a preview within 5 s). */
  readonly previewPollingIntervalSeconds?: number;
  /** How the preview job loads sharp (tests pass one that fails). Default: `import('sharp')`. */
  readonly loadSharp?: LoadSharp;
  /** With SMTP configured: every role can queue email, and those that `work` send it. */
  readonly mail?: { readonly smtp: SmtpSettings; readonly sessionSecret: string };
  /** When a backup was last restored here: the daily jobs then don't catch up (SPEC-072). */
  readonly restoredAt?: Date | undefined;
  /** Seconds between polls of the email queue when idle. Default: the worker's own (2 s). */
  readonly emailPollingIntervalSeconds?: number;
  /** Scheduled backups (SPEC-072 §4.5): the `all` and `worker` roles. */
  readonly backup?: CreateBackupDeps & { readonly schedule: readonly string[] | null };
}

/** What `registerJobs` needs: everything but the connection string, which only pg-boss uses. */
export type JobSetup = Omit<JobOptions, 'databaseUrl'>;

/** The part of pg-boss that `registerJobs` uses. */
export type JobQueue = Pick<
  PgBoss,
  'createQueue' | 'schedule' | 'work' | 'offWork' | 'send' | 'findJobs'
>;

export async function startJobs(options: JobOptions): Promise<Jobs> {
  const work = options.work ?? true;
  const jobLog = options.log.child({ component: 'jobs' });
  const boss = new PgBoss({
    connectionString: withoutApplicationName(options.databaseUrl),
    schema: JOB_SCHEMA,
    application_name: 'surface-jobs',
    max: 4,
    // No telemetry leaves the process (CLAUDE.md rule 5); keep pg-boss's hooks off too.
    openTelemetry: { enabled: false },
    // Only queuing: no maintenance, no cron; the replicas that run jobs do both.
    ...(work ? {} : { supervise: false, schedule: false }),
  });
  // pg-boss reports background failures as events; an unhandled 'error' would crash the process.
  boss.on('error', (error) => jobLog.error({ err: loggableError(error) }, 'job queue error'));
  await boss.start();
  // Aborts a running backup at shutdown, so its database connections are given back.
  const stopping = new AbortController();
  try {
    await registerJobs(boss, { ...options, restoredAt: await restoreTime(options.pool) });
    if (work) {
      // A backup that can't be set up must not stop the server.
      await registerBackups(boss, options, stopping.signal).catch((error: unknown) => {
        jobLog.error({ err: loggableError(error) }, 'scheduled backups are not running');
      });
    }
  } catch (error) {
    await boss.stop({ graceful: false }).catch(() => undefined);
    throw error;
  }

  return {
    boss,
    // Stops the workers too, the email worker's included.
    stop: () => {
      stopping.abort(new Error('Surface is shutting down.'));
      return boss.stop({ graceful: true, timeout: 10_000 });
    },
  };
}

/** Creates this role's queues and starts its schedules and workers on a started `boss`. */
export async function registerJobs(
  boss: JobQueue,
  {
    pool,
    blobs,
    executor,
    metrics,
    clock = () => new Date(),
    log,
    pollingIntervalSeconds = 30,
    work = true,
    mail,
    emailPollingIntervalSeconds,
    previewPollingIntervalSeconds = 2,
    loadSharp,
    restoredAt,
  }: JobSetup,
): Promise<void> {
  const jobLog = log.child({ component: 'jobs' });
  // Every role queues previews (SPEC-014 §4.4), the `web` role too, so every role makes the queue.
  await createPreviewQueue(boss);
  await createAutomationQueue(boss);
  await createNotificationQueue(boss);
  if (!work) {
    // Every role that queues email needs the queue, the `web` role too.
    if (mail) await createEmailQueue(boss);
    return;
  }

  if (mail) {
    // Creates the queue too.
    await startEmailWorker(boss, {
      smtp: mail.smtp,
      sessionSecret: mail.sessionSecret,
      log,
      record: recordEmailIn(pool),
      composeDigest: digestComposer(pool, clock),
      ...(emailPollingIntervalSeconds === undefined
        ? {}
        : { pollingIntervalSeconds: emailPollingIntervalSeconds }),
    });
  }

  const prune = QUEUES.idempotencyPrune;
  await boss.createQueue(prune.name);
  await boss.schedule(prune.name, prune.cron);
  await boss.work(prune.name, { pollingIntervalSeconds }, async () => {
    const deleted = await pruneIdempotency(pool);
    jobLog.info({ queue: prune.name, deleted }, 'pruned idempotency keys');
  });

  const syncPrune = QUEUES.syncLogPrune;
  await boss.createQueue(syncPrune.name);
  await boss.schedule(syncPrune.name, syncPrune.cron);
  await boss.work(syncPrune.name, { pollingIntervalSeconds }, async () => {
    const before = new Date(Date.now() - SYNC_LOG_RETENTION_DAYS * 24 * 60 * 60 * 1000);
    const deleted = await pruneSyncLog(drizzle({ client: pool, casing: 'snake_case' }), before);
    jobLog.info({ queue: syncPrune.name, deleted }, 'pruned sync log');
  });

  // One run at a time across replicas (ADR-0024): an `exclusive` queue holds one job queued or
  // active, and the schedule's `singletonKey` names it. Two runs at once would still be safe.
  const files = fileJobs({ db: pgFileDb(pool), blobs, log: jobLog });
  for (const [queue, run] of [
    [QUEUES.filesCleanup, files.cleanup],
    [QUEUES.filesSweep, files.sweep],
  ] as const) {
    await boss.createQueue(queue.name, {
      policy: 'exclusive',
      expireInSeconds: queue.expireInSeconds,
    });
    await boss.schedule(queue.name, queue.cron, null, { singletonKey: queue.name });
    // Skipped while a backup copies the uploads (SPEC-072 AC-10).
    await boss.work(queue.name, { pollingIntervalSeconds }, async () => {
      const ran = await unlessBackingUp(pool, async (signal) => {
        await run(queue.name, signal);
        return true;
      });
      if (!ran) jobLog.info({ queue: queue.name }, 'skipped: a backup is running');
    });
  }

  const tick = QUEUES.cyclesTick;
  await boss.createQueue(tick.name, { policy: 'exclusive', expireInSeconds: tick.expireInSeconds });
  await boss.schedule(tick.name, tick.cron, null, { singletonKey: tick.name });
  await boss.work(tick.name, { pollingIntervalSeconds }, async () => {
    await cyclesTick({ teams: cycleTeams(pool), executor, log: jobLog });
  });

  // SPEC-014 §4.4: one preview at a time per process (`batchSize` 1, pg-boss's one local worker),
  // its decode on the process's shared limiter.
  const preview = previewJobHandler({
    db: pgPreviewDb(pool),
    files: pgFileDb(pool),
    blobs,
    executor,
    make: previewMaker(jobLog, loadSharp),
    log: jobLog,
  });
  await boss.work(
    PREVIEW_QUEUE.name,
    { pollingIntervalSeconds: previewPollingIntervalSeconds, batchSize: 1 },
    // One job per call; the outcome is stored as the job's output.
    async ([job]) => (job === undefined ? undefined : preview(job.data)),
  );

  // SPEC-030 §4.3: queued by status changes, never scheduled.
  await boss.work(
    AUTOMATION_QUEUE.name,
    { pollingIntervalSeconds: previewPollingIntervalSeconds },
    issueAutomationsHandler({ executor, log: jobLog }),
  );

  // SPEC-040 §5.2: queued by the events that can notify, polled every second.
  await boss.work(
    NOTIFICATION_QUEUE.name,
    NOTIFICATION_WORK,
    notificationFanOutHandler({ executor, log: jobLog }),
  );
  // SPEC-040 §6.1: one run at a time across replicas; two would still send once. Without SMTP it
  // only moves the clocks, so setting email up later sends no backlog.
  const digest = QUEUES.notificationDigest;
  await boss.createQueue(digest.name, {
    policy: 'exclusive',
    expireInSeconds: digest.expireInSeconds,
  });
  await boss.schedule(digest.name, digest.cron, null, { singletonKey: digest.name });
  const runDigest = mail
    ? notificationDigestRun({ db: pgNotificationDigestDb(pool), executor, log: jobLog })
    : skipDigestsRun({ executor, log: jobLog });
  await boss.work(digest.name, { pollingIntervalSeconds }, async () => {
    await runDigest();
  });
  await registerDailyJob(
    boss,
    notificationPruneJob(QUEUES.notificationPrune, {
      db: pgNotificationPruneDb(pool),
      executor,
      clock,
      log: jobLog,
    }),
    { clock, log: jobLog, pollingIntervalSeconds, restoredAt },
  );

  // SPEC-015 §6.3: the daily issue jobs, one run at a time across replicas, caught up on start.
  const trashDb = pgTrashDb(pool);
  const issueTrash = trashPurgeJob(QUEUES.trashPurge, {
    db: trashDb,
    executor,
    clock,
    log: jobLog,
    ...(metrics ? { metrics: trashPurgeMetrics(metrics, trashDb, jobLog, clock) } : {}),
  });
  await registerDailyJob(
    boss,
    {
      ...issueTrash,
      // SPEC-033 §6: the same daily run purges and archives the projects that are due.
      run: async (signal) => {
        const counts = await issueTrash.run(signal);
        await expireProjects({ pool, executor, clock, log: jobLog, ...(signal ? { signal } : {}) });
        // SPEC-043 §4.3: and the documents deleted 30 days ago.
        await expireDocuments({
          pool,
          executor,
          clock,
          log: jobLog,
          ...(signal ? { signal } : {}),
        });
        return counts;
      },
    },
    { clock, log: jobLog, pollingIntervalSeconds, restoredAt },
  );
  await registerDailyJob(
    boss,
    autoCloseJob(QUEUES.autoClose, {
      db: pgAutoCloseDb(pool),
      executor,
      clock,
      log: jobLog,
      ...(metrics ? { metrics: autoCloseMetrics(metrics) } : {}),
    }),
    { clock, log: jobLog, pollingIntervalSeconds, restoredAt },
  );
  await registerDailyJob(
    boss,
    autoArchiveJob(QUEUES.autoArchive, {
      db: pgAutoArchiveDb(pool),
      executor,
      clock,
      log: jobLog,
      ...(metrics ? { metrics: autoArchiveMetrics(metrics) } : {}),
    }),
    { clock, log: jobLog, pollingIntervalSeconds, restoredAt },
  );
  await registerDailyJob(boss, auditPruneJob(QUEUES.auditPrune, { db: pool, clock }), {
    clock,
    log: jobLog,
    pollingIntervalSeconds,
    restoredAt,
  });
}

/** When a backup was last restored here. A database that can't say counts as just restored. */
async function restoreTime(pool: Pool): Promise<Date | undefined> {
  try {
    const found = await pool.query<{ found: boolean }>(
      "SELECT to_regclass('public.system_status') IS NOT NULL AS found",
    );
    if (!found.rows[0]?.found) return undefined;
    const { rows } = await pool.query<{ updated_at: Date }>(
      "SELECT updated_at FROM system_status WHERE key = 'restore'",
    );
    return rows[0]?.updated_at;
  } catch {
    return new Date();
  }
}

/** The scheduled backup (SPEC-072 §4.5), in the roles that run jobs. */
export async function registerBackups(
  boss: BackupQueue,
  { pool, backup, clock = () => new Date(), log, pollingIntervalSeconds = 30 }: JobSetup,
  stopping: AbortSignal,
): Promise<void> {
  if (!backup) return;
  const jobLog = log.child({ component: 'jobs' });
  await registerBackupJob(
    boss,
    {
      times: backup.schedule,
      dir: backup.dir,
      run: (signal) =>
        createBackup(backup, 'auto', {
          signal: signal ? AbortSignal.any([signal, stopping]) : stopping,
        }),
      history: async () => withFiles(await backupHistory(pool), backup.dir, clock()),
      // Never waits: a file job or another backup may hold a lock for hours.
      recover: async () => {
        try {
          const lock = await backup.db.lockRuns();
          if (!lock) return;
          try {
            await backup.db.failStaleRuns();
            await removePartials(backup.dir);
          } finally {
            await lock.release();
          }
        } catch (error) {
          jobLog.warn({ err: loggableError(error) }, 'could not clean up after an old backup');
        }
      },
      clock,
      log: jobLog,
    },
    { pollingIntervalSeconds },
  );
}
