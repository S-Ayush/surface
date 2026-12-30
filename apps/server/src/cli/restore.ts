/** `surface restore <file> [--replace] [--json]` (SPEC-072 §4.6, §4.7). No prompt. */
import type { Logger } from 'pino';
import { pgTools } from '../backup/pg-tools.js';
import { pgRestoreDb } from '../backup/restore-db.js';
import { databaseOnThisMachine, RestoreError, restoreBackup } from '../backup/restore.js';
import { backupsDir } from '../backup/store.js';
import { buildInfo } from '../build-info.js';
import type { Config } from '../config.js';
import { uploadsDir } from '../data-dir.js';
import { loadMigrations } from '../db/migrate.js';
import { createPool } from '../db/pool.js';
import { loggableError } from '../executor/log-error.js';
import { QUEUES } from '../jobs/index.js';
import { localBlobStore } from '../files/blob-store.js';
import { createLogger } from '../logger.js';
import { BACKUP_WARNING, EXIT, type CliIo } from './io.js';

/** The next run of a daily cron `M H * * *`, in UTC. */
export function nextDailyRun(cron: string, now: Date): Date {
  const [minute, hour] = cron.split(' ').map(Number);
  const next = new Date(now);
  next.setUTCHours(hour ?? 0, minute ?? 0, 0, 0);
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
  return next;
}

export async function restoreCommand(
  io: CliIo,
  config: Config,
  file: string,
  {
    json,
    replace,
    skipSpaceCheck,
    logger,
  }: { json: boolean; replace: boolean; skipSpaceCheck: boolean; logger?: Logger },
): Promise<number> {
  const log = logger ?? createLogger(config, { write: io.err });
  const info = buildInfo();
  const migrations = loadMigrations();
  const pool = createPool(config.databaseUrl, log, {
    max: 4,
    applicationName: 'surface-cli-restore',
  });
  try {
    const result = await restoreBackup(
      {
        db: pgRestoreDb(pool, { log, appVersion: info.version, migrations }),
        tools: pgTools({ databaseUrl: config.databaseUrl, toolPath: config.toolPath }),
        blobs: localBlobStore(uploadsDir(config.dataDir)),
        dir: backupsDir(config.dataDir),
        uploads: uploadsDir(config.dataDir),
        version: info.version,
        migrations: migrations.map((m) => m.tag),
        log,
        databaseOnThisMachine: databaseOnThisMachine(config.databaseUrl),
      },
      file,
      { replace, skipSpaceCheck },
    );
    const purge = nextDailyRun(QUEUES.trashPurge.cron, new Date()).toISOString();
    if (json) {
      io.out(`${JSON.stringify({ ok: true, ...result, trashPurgeAt: purge })}\n`);
      return EXIT.ok;
    }
    io.out(
      [
        `Restored the backup of ${result.createdAt} (Surface ${result.version}): ${result.people} people, ${result.issues} issues, ${result.files} files.`,
        'Everyone must log in again. Changes made since the backup are undone: keys and invites',
        'revoked since then work again, and users deactivated since then are active again.',
        `Trash is next purged at ${purge.slice(0, 16).replace('T', ' ')} UTC, or later if Surface`,
        'is not running then. Recover what you need from it before that.',
        BACKUP_WARNING,
        'Start Surface: docker compose up -d',
        '',
      ].join('\n'),
    );
    return EXIT.ok;
  } catch (error) {
    const failure = error instanceof RestoreError ? error : undefined;
    if (!failure) log.error({ err: loggableError(error) }, 'restore failed');
    // Anything unexpected came before the load: from there on every failure is a `RestoreError`.
    const message = failure?.message ?? 'The restore failed, and the database was not changed.';
    if (json) io.out(`${JSON.stringify({ ok: false, message })}\n`);
    else io.err(`${message}\n`);
    return failure?.exitCode ?? EXIT.failure;
  } finally {
    await pool.end().catch(() => undefined);
  }
}
