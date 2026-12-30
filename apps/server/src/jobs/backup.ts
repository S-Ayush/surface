/**
 * The `backup` job (SPEC-072 §4.5): one schedule per time of `BACKUP_SCHEDULE`, one run at a time
 * across replicas, one retry after 15 minutes, and a catch-up run when a scheduled time passed
 * while the server was off.
 */
import { constants } from 'node:fs';
import { access, mkdir } from 'node:fs/promises';
import type { PgBoss } from 'pg-boss';
import { BackupError, type BackupLog } from '../backup/create.js';
import { cronOf, needsCatchUp, type BackupHistory } from '../backup/schedule.js';

export const BACKUP_QUEUE = {
  name: 'backup',
  expireInSeconds: 2 * 60 * 60,
  retryLimit: 1,
  retryDelay: 15 * 60,
} as const;

/** A time as a pg-boss schedule key, which may hold no colon. */
const scheduleKey = (time: string) => time.replace(':', '-');

export type BackupQueue = Pick<
  PgBoss,
  'createQueue' | 'schedule' | 'unschedule' | 'getSchedules' | 'work' | 'send'
>;

export interface BackupJobDeps {
  /** `BACKUP_SCHEDULE`'s times; `null` when off. */
  readonly times: readonly string[] | null;
  readonly dir: string;
  readonly run: (signal: AbortSignal | undefined) => Promise<unknown>;
  readonly history: () => Promise<BackupHistory>;
  /**
   * E-1: marks the rows of killed runs and deletes their partial files, if no backup runs. It
   * never waits and never throws.
   */
  readonly recover: () => Promise<void>;
  readonly clock: () => Date;
  readonly log: BackupLog;
}

export async function registerBackupJob(
  queue: BackupQueue,
  { times, dir, run, history, recover, clock, log }: BackupJobDeps,
  { pollingIntervalSeconds }: { pollingIntervalSeconds: number },
): Promise<void> {
  const { name, expireInSeconds, retryLimit, retryDelay } = BACKUP_QUEUE;
  await queue.createQueue(name, { policy: 'exclusive', expireInSeconds });
  // Times taken out of the configuration stop firing.
  for (const schedule of await queue.getSchedules(name)) {
    if (!times?.map(scheduleKey).includes(schedule.key)) {
      await queue.unschedule(name, schedule.key);
    }
  }
  await recover();
  if (times === null) return;

  // A warning, not a failed start: the rest of Surface works (SPEC-004 E5).
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await access(dir, constants.W_OK);
  } catch {
    log.warn(
      { path: dir },
      'the backups folder is not writable: backups will fail. It must be writable by the user Surface runs as (uid 10001 in the image)',
    );
  }

  const send = { singletonKey: name, retryLimit, retryDelay };
  for (const time of times) {
    await queue.schedule(name, cronOf(time), null, { ...send, key: scheduleKey(time) });
  }
  await queue.work(name, { pollingIntervalSeconds }, async ([job]) => {
    // Before setup, or after the database was lost, there is nothing worth keeping (§4.5).
    if (!(await history()).workspaceCreatedAt) {
      log.info({ queue: name }, 'no workspace yet: no backup');
      return;
    }
    try {
      await run(job?.signal);
    } catch (error) {
      // E-3: another run has it. Not a failure.
      if (error instanceof BackupError && error.code === 'BACKUP_RUNNING') return;
      log.error(
        { code: error instanceof BackupError ? error.code : 'INTERNAL', reason: String(error) },
        'scheduled backup failed',
      );
      throw error;
    }
  });
  let known: BackupHistory;
  try {
    known = await history();
  } catch (error) {
    log.warn({ reason: String(error) }, 'could not read past backups: not catching up');
    return;
  }
  if (needsCatchUp(times, known, clock())) {
    await queue.send(name, null, send);
    log.info({ queue: name }, 'backup queued to catch up');
  }
}
