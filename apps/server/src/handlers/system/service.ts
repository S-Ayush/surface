/**
 * What `system.get` shows and `system.sendTestEmail` counts (SPEC-072 §6; PLAN-072 S4).
 *
 * Each part is read by itself on the service's own connections: one that fails is `null` and the
 * rest is returned. The answer holds no credential, path or storage key (§5, AC-14).
 */
import { lstat, statfs } from 'node:fs/promises';
import path from 'node:path';
import type { z } from 'zod';
import type { SystemStatusSchema } from '@surface/operations';
import { readManifest } from '../../backup/manifest-file.js';
import { isOverdue } from '../../backup/schedule.js';
import {
  backupHistory,
  backupsDir,
  listBackups,
  stampTime,
  withFiles,
} from '../../backup/store.js';
import type { BuildInfo } from '../../build-info.js';
import { smtpTarget } from '../../cli/doctor/probes.js';
import type { Config } from '../../config.js';
import { LOCKS } from '../../db/locks.js';
import type { Pool } from '../../db/pool.js';
import { loggableError } from '../../executor/log-error.js';
import { EMAIL_STATUS_KEY, EmailStatusSchema } from '../../mail/status.js';
import { allowTestEmail } from './test-email-limit.js';

export type SystemStatus = z.input<typeof SystemStatusSchema>;

export interface TestRecipient {
  readonly email: string;
  readonly workspaceName: string;
}

export interface SystemService {
  read(): Promise<SystemStatus>;
  /** Whether SMTP is set up. */
  readonly emailConfigured: boolean;
  /** Whom a test email goes to: the caller, and nobody else. `undefined` if unknown. */
  recipient(userId: string): Promise<TestRecipient | undefined>;
  /** Counts one test email of `userId`; over the limit, the seconds until the next is allowed. */
  countTestEmail(userId: string, now: Date): Promise<number | undefined>;
}

export interface SystemServiceDeps {
  readonly config: Pick<Config, 'smtp' | 'backup' | 'dataDir'>;
  readonly pool: Pool;
  readonly build: BuildInfo;
  readonly startedAt: Date;
  readonly log: { warn(object: object, message: string): void };
  readonly now?: () => Date;
  readonly freeBytes?: (dir: string) => Promise<number>;
}

/** Sizes are cached this long (§6). */
export const SIZES_TTL_MS = 60_000;

const diskFree = async (dir: string) => {
  const stats = await statfs(dir);
  return stats.bavail * stats.bsize;
};

/** A value read at most once a minute; a failed read is not kept. */
function cached<T>(now: () => Date, read: () => Promise<T>): () => Promise<T> {
  let kept: { at: number; value: Promise<T> } | undefined;
  return () => {
    const at = now().getTime();
    if (kept && at - kept.at < SIZES_TTL_MS) return kept.value;
    const value = read();
    kept = { at, value };
    value.catch(() => (kept = undefined));
    return value;
  };
}

/**
 * The host and port Surface connects to. A URL whose password holds an unencoded `/` or `?`
 * parses with part of the credentials where the host belongs: then neither is shown.
 */
export function smtpAddress(smtpUrl: string): { host: string | null; port: number | null } {
  try {
    const url = new URL(smtpUrl);
    if (`${url.pathname}${url.search}${url.hash}`.includes('@')) return { host: null, port: null };
    const { host, port } = smtpTarget(smtpUrl);
    return { host: host === '' ? null : host, port };
  } catch {
    return { host: null, port: null };
  }
}

export function createSystemService(deps: SystemServiceDeps): SystemService {
  const { config, pool, log } = deps;
  const now = deps.now ?? (() => new Date());
  const dir = backupsDir(config.dataDir);
  const freeBytes = deps.freeBytes ?? diskFree;

  async function part<T>(name: string, read: () => Promise<T>): Promise<T | null> {
    try {
      return await read();
    } catch (error) {
      log.warn({ part: name, err: loggableError(error) }, 'could not read the system status');
      return null;
    }
  }

  const schema = async () => {
    const { rows } = await pool.query<{ tag: string }>(
      'SELECT tag FROM schema_migrations ORDER BY idx DESC LIMIT 1',
    );
    return rows[0]?.tag ?? null;
  };

  const databaseSize = cached(now, async () => {
    const { rows } = await pool.query<{ bytes: string }>(
      'SELECT pg_database_size(current_database())::text AS bytes',
    );
    return Number(rows[0]?.bytes);
  });

  const database = async () => {
    const { rows } = await pool.query<{ version: string }>(
      "SELECT current_setting('server_version') AS version",
    );
    // Distributions append their package: "17.2 (Debian 17.2-1.pgdg120+1)".
    const version = rows[0]?.version.split(' ')[0] ?? '';
    return { ok: true, version, bytes: await databaseSize() };
  };

  const email = async () => {
    const { rows } = await pool.query<{ value: unknown }>(
      'SELECT value FROM system_status WHERE key = $1',
      [EMAIL_STATUS_KEY],
    );
    const sent = EmailStatusSchema.safeParse(rows[0]?.value ?? {});
    const status = sent.success ? sent.data : {};
    const { smtp } = config;
    return {
      configured: smtp !== null,
      ...(smtp ? smtpAddress(smtp.url) : { host: null, port: null }),
      from: smtp?.from ?? null,
      lastSuccessAt: status.lastSuccessAt ?? null,
      lastFailureAt: status.lastFailureAt ?? null,
      lastErrorCode: status.lastErrorCode ?? null,
    };
  };

  /** The newest successful backup: from its run, or from its file where no run says (§4.5). */
  const lastSuccess = async () => {
    const { rows } = await pool.query<{
      at: Date;
      kind: 'auto' | 'manual';
      file_name: string | null;
      bytes: string | null;
      skipped: number;
    }>(
      `SELECT started_at AS at, kind, file_name, bytes, skipped_files AS skipped FROM backup_runs
        WHERE status = 'succeeded' ORDER BY started_at DESC LIMIT 1`,
    );
    const run = rows[0];
    const file = (await listBackups(dir)).filter((found) => stampTime(found.stamp) <= now()).at(-1);
    // A file is named for the second its run started in, so a run's own file is never later.
    if (file && (!run || stampTime(file.stamp) > run.at)) {
      const manifest = await readManifest(path.join(dir, file.name));
      return {
        at: stampTime(file.stamp).toISOString(),
        kind: file.kind,
        fileName: file.name,
        bytes: file.bytes,
        skipped: manifest?.skipped ?? 0,
      };
    }
    if (!run) return null;
    return {
      at: run.at.toISOString(),
      kind: run.kind,
      fileName: run.file_name,
      bytes: run.bytes === null ? null : Number(run.bytes),
      skipped: run.skipped,
    };
  };

  const lastFailure = async () => {
    const { rows } = await pool.query<{ at: Date; error_code: string | null }>(
      `SELECT started_at AS at, error_code FROM backup_runs
        WHERE status = 'failed' ORDER BY started_at DESC LIMIT 1`,
    );
    const run = rows[0];
    return run ? { at: run.at.toISOString(), errorCode: run.error_code ?? 'INTERNAL' } : null;
  };

  /** Whether a backup holds the lock: a row left `running` by a killed run says nothing. */
  const running = async () => {
    const { rows } = await pool.query(
      `SELECT 1 FROM pg_locks
        WHERE locktype = 'advisory' AND granted AND objsubid = 1
          AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
          AND (classid::bigint << 32) | objid::bigint = $1::bigint
        LIMIT 1`,
      [LOCKS.backup],
    );
    return rows.length > 0;
  };

  const backup = async () => {
    const at = now();
    const { schedule, retention } = config.backup;
    const history = await withFiles(await backupHistory(pool), dir, at);
    return {
      schedule: schedule === null ? null : [...schedule],
      retention,
      overdue: isOverdue(schedule, history, at),
      lastSuccess: await lastSuccess(),
      lastFailure: await lastFailure(),
      running: await running(),
    };
  };

  const storage = cached(now, async () => {
    const { rows } = await pool.query<{ bytes: string; count: string }>(
      `SELECT COALESCE(sum(size), 0)::text AS bytes, count(*)::text AS count
         FROM (SELECT DISTINCT storage_key, size FROM files) AS f`,
    );
    const backups = await listBackups(dir);
    // The first backup makes the folder; until then its volume is the data directory's.
    const volume = await lstat(dir).then(
      () => dir,
      () => config.dataDir,
    );
    return {
      uploadsBytes: Number(rows[0]?.bytes),
      uploadsCount: Number(rows[0]?.count),
      backupsBytes: backups.reduce((sum, file) => sum + file.bytes, 0),
      freeBytes: await freeBytes(volume),
    };
  });

  return {
    async read() {
      return {
        version: deps.build.version,
        commit: deps.build.commit,
        schema: await part('schema', schema),
        startedAt: deps.startedAt.toISOString(),
        database: await part('database', database),
        email: await part('email', email),
        backup: await part('backup', backup),
        storage: await part('storage', storage),
      };
    },
    emailConfigured: config.smtp !== null,
    async recipient(userId) {
      const { rows } = await pool.query<{ email: string; workspace: string | null }>(
        `SELECT email, (SELECT name FROM workspace LIMIT 1) AS workspace
           FROM users WHERE id = $1`,
        [userId],
      );
      const row = rows[0];
      return row && { email: row.email, workspaceName: row.workspace ?? 'Surface' };
    },
    countTestEmail: (userId, at) => allowTestEmail(pool, userId, at),
  };
}
