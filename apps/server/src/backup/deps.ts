/** What `createBackup` needs from the configuration and a pool, for the job and the CLI. */
import { buildInfo } from '../build-info.js';
import type { Config } from '../config.js';
import { uploadsDir } from '../data-dir.js';
import type { Pool } from '../db/pool.js';
import type { BackupLog, CreateBackupDeps } from './create.js';
import { pgTools } from './pg-tools.js';
import { backupsDir, pgBackupDb } from './store.js';

export function backupDeps(config: Config, pool: Pool, log: BackupLog): CreateBackupDeps {
  return {
    db: pgBackupDb(pool),
    tools: pgTools({ databaseUrl: config.databaseUrl, toolPath: config.toolPath }),
    dir: backupsDir(config.dataDir),
    uploads: uploadsDir(config.dataDir),
    version: buildInfo().version,
    retention: config.backup.retention,
    log,
  };
}
