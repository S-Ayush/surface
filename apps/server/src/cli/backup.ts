/** `surface backup [--json]` (SPEC-072 §4.7): a manual backup. It works while Surface runs. */
import type { Logger } from 'pino';
import { BackupError, createBackup } from '../backup/create.js';
import { backupDeps } from '../backup/deps.js';
import type { Config } from '../config.js';
import { createPool } from '../db/pool.js';
import { loggableError } from '../executor/log-error.js';
import { createLogger } from '../logger.js';
import { BACKUP_WARNING, EXIT, type CliIo } from './io.js';
import { formatBytes } from './doctor/checks.js';

export async function backupCommand(
  io: CliIo,
  config: Config,
  { json, logger }: { json: boolean; logger?: Logger },
): Promise<number> {
  // Logs go to stderr, so stdout holds only the result.
  const log = logger ?? createLogger(config, { write: io.err });
  // One connection holds the lock.
  const pool = createPool(config.databaseUrl, log, {
    max: 2,
    applicationName: 'surface-cli-backup',
  });
  try {
    const result = await createBackup(backupDeps(config, pool, log), 'manual');
    if (json) {
      io.out(`${JSON.stringify({ ok: true, ...result })}\n`);
      return EXIT.ok;
    }
    io.out(`Backup saved: ${result.path} (${formatBytes(result.bytes)})\n`);
    if (result.skipped > 0) {
      io.out(
        `Warning: ${result.skipped} uploaded file(s) are missing or damaged on disk and are not in the backup. Check the uploads folder.\n`,
      );
    }
    io.out(`It is on the same disk as Surface: copy it to another machine. ${BACKUP_WARNING}\n`);
    return EXIT.ok;
  } catch (error) {
    const failure = error instanceof BackupError ? error : undefined;
    if (!failure || failure.code === 'INTERNAL') {
      log.error({ err: loggableError(failure?.cause ?? error) }, 'backup failed');
    }
    const code = failure?.code ?? 'INTERNAL';
    const message = failure?.message ?? 'The backup failed. See the log above.';
    if (json) io.out(`${JSON.stringify({ ok: false, code, message })}\n`);
    else io.err(`${message} (${code})\n`);
    return EXIT.failure;
  } finally {
    await pool.end().catch(() => undefined);
  }
}
