/** `surface restore <file> [--replace] [--json]` (SPEC-072 §4.6, §4.7). No prompt. */
import type { Logger } from 'pino';
import { pgTools } from '../backup/pg-tools.js';
import { pgRestoreDb } from '../backup/restore-db.js';
import { RestoreError, restoreBackup } from '../backup/restore.js';
import { backupsDir } from '../backup/store.js';
import { buildInfo } from '../build-info.js';
import type { Config } from '../config.js';
import { uploadsDir } from '../data-dir.js';
import { loadMigrations } from '../db/migrate.js';
import { createPool } from '../db/pool.js';
import { loggableError } from '../executor/log-error.js';
import { localBlobStore } from '../files/blob-store.js';
import { createLogger } from '../logger.js';
import { EXIT, type CliIo } from './io.js';

export async function restoreCommand(
  io: CliIo,
  config: Config,
  file: string,
  { json, replace, logger }: { json: boolean; replace: boolean; logger?: Logger },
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
      },
      file,
      { replace },
    );
    if (json) {
      io.out(`${JSON.stringify({ ok: true, ...result })}\n`);
      return EXIT.ok;
    }
    io.out(
      [
        `Restored the backup of ${result.createdAt} (Surface ${result.version}): ${result.people} people, ${result.issues} issues, ${result.files} files.`,
        'Everyone must log in again. Review API keys: keys revoked after this backup work again.',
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
