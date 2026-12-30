/**
 * Where backups are kept (SPEC-072 §4.3) and what the database records about them (§4.2): the
 * file names, the `backup_runs` rows and the locks.
 */
import { randomUUID } from 'node:crypto';
import { lstat, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { PoolClient } from 'pg';
import type { BackupKind } from '../db/schema/system.js';
import { LOCKS } from '../db/locks.js';
import type { Pool } from '../db/pool.js';
import { readManifest } from './manifest-file.js';
import type { BackupHistory } from './schedule.js';

export const backupsDir = (dataDir: string) => path.join(dataDir, 'backups');

const NAME = /^surface-(auto|manual)-(\d{8}T\d{6}Z)-v([0-9A-Za-z.+-]+)\.tar$/;
/** What a killed run leaves: `<name>.partial` and `<name>.dump.partial`. */
const PARTIAL = /^surface-(auto|manual)-\d{8}T\d{6}Z-v[0-9A-Za-z.+-]+\.tar(\.dump)?\.partial$/;

export interface BackupName {
  readonly name: string;
  readonly kind: BackupKind;
  /** `YYYYMMDDTHHMMSSZ`, which sorts by time. */
  readonly stamp: string;
}

export function parseBackupName(name: string): BackupName | undefined {
  const match = NAME.exec(name);
  if (!match?.[2]) return undefined;
  return { name, kind: match[1] === 'auto' ? 'auto' : 'manual', stamp: match[2] };
}

export function backupName(kind: BackupKind, at: Date, version: string): string {
  const stamp = at
    .toISOString()
    .replace(/\.\d+Z$/, 'Z')
    .replace(/[-:]/g, '');
  return `surface-${kind}-${stamp}-v${version.replace(/[^0-9A-Za-z.+-]/g, '-')}.tar`;
}

async function names(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
}

/** The complete backup files of the folder, with their sizes. Links and folders are not ours. */
export async function listBackups(dir: string): Promise<(BackupName & { bytes: number })[]> {
  const found: (BackupName & { bytes: number })[] = [];
  for (const name of await names(dir)) {
    const parsed = parseBackupName(name);
    if (!parsed) continue;
    const stats = await lstat(path.join(dir, name)).catch(() => undefined);
    if (stats?.isFile()) found.push({ ...parsed, bytes: stats.size });
  }
  return found.sort((a, b) => (a.stamp < b.stamp ? -1 : a.stamp > b.stamp ? 1 : 0));
}

/** E-1: only while holding the backup lock, so no run's partial file is in use. */
export async function removePartials(dir: string): Promise<void> {
  for (const name of await names(dir)) {
    if (PARTIAL.test(name)) await rm(path.join(dir, name), { force: true });
  }
}

export interface Snapshot {
  /** For `pg_dump --snapshot`: it dumps exactly what the reads below see. */
  readonly id: string;
  /** The storage key of every file the dump lists. */
  fileKeys(): Promise<string[]>;
  appliedMigrations(): Promise<string[]>;
  /** `null` before setup. */
  workspaceId(): Promise<string | null>;
  syncPosition(): Promise<number>;
  release(): Promise<void>;
}

export interface BackupLock {
  /** Throws if the lock's connection is gone, and the lock with it. */
  check(): Promise<void>;
  release(): Promise<void>;
}

export interface BackupDb {
  /**
   * `undefined` when another backup or restore holds the lock. Waits for running file jobs,
   * until `signal` aborts.
   */
  lock(signal?: AbortSignal): Promise<BackupLock | undefined>;
  /** Only the backup lock, without ever waiting: for the clean-up at start (E-1). */
  lockRuns(): Promise<BackupLock | undefined>;
  snapshot(): Promise<Snapshot>;
  /** Marks `running` rows of killed runs as failed. Only while holding the lock. */
  failStaleRuns(): Promise<void>;
  /** The new row's id, or `undefined` on a database from before the table existed. */
  startRun(kind: BackupKind, version: string): Promise<string | undefined>;
  succeedRun(id: string, fileName: string, bytes: number, skipped: number): Promise<void>;
  failRun(id: string, errorCode: string): Promise<void>;
  /** Deletes rows older than 90 days, except the newest success. */
  pruneRuns(): Promise<void>;
  sizes(): Promise<{ databaseBytes: number; uploadsBytes: number }>;
  /** The live workspace's id, outside any snapshot; `null` before setup. */
  workspaceId(): Promise<string | null>;
  serverMajor(): Promise<number>;
}

/** 42P01 undefined_table: `surface backup` also runs before the new migrations (§4.8). */
const isMissingTable = (error: unknown) =>
  typeof error === 'object' && error !== null && Reflect.get(error, 'code') === '42P01';

async function unlessMissing<T>(run: () => Promise<T>): Promise<T | undefined> {
  try {
    return await run();
  } catch (error) {
    if (isMissingTable(error)) return undefined;
    throw error;
  }
}

/**
 * A connection holding session advisory locks. It is destroyed on release, so a lock can't
 * outlive its use, whatever state the connection is in.
 */
async function lockingClient(pool: Pool): Promise<PoolClient> {
  const client = await pool.connect();
  // A dropped connection is found by the next query, not by crashing the process.
  client.on('error', () => undefined);
  return client;
}

/** The storage key of every file the database knows. */
export async function fileKeys(db: Pick<Pool, 'query'>): Promise<string[]> {
  const { rows } = await db.query<{ storage_key: string }>(
    'SELECT DISTINCT storage_key FROM files ORDER BY storage_key',
  );
  return rows.map((row) => row.storage_key);
}

/** The last sync id handed out; 0 on a database without the table. */
export async function syncPosition(db: Pick<Pool, 'query'>): Promise<number> {
  const found = await unlessMissing(() =>
    db.query<{ v: string }>('SELECT max(last_sync_id)::text AS v FROM sync_state'),
  );
  return Number(found?.rows[0]?.v ?? 0);
}

async function tryBackupLock(
  pool: Pool,
  files: boolean,
  { signal, pollMs = 1000 }: { signal?: AbortSignal | undefined; pollMs?: number } = {},
): Promise<BackupLock | undefined> {
  const client = await lockingClient(pool);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    client.release(true);
  };
  const tryLock = async (key: string) => {
    const { rows } = await client.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock($1) AS locked',
      [key],
    );
    return rows[0]?.locked === true;
  };
  try {
    if (!(await tryLock(LOCKS.backup))) {
      release();
      return undefined;
    }
    if (files) {
      // Asked again and again, never queued: a wait that is aborted leaves nothing on the server.
      for (;;) {
        signal?.throwIfAborted();
        if (await tryLock(LOCKS.backupFiles)) break;
        await delay(pollMs, undefined, { signal }).catch(() => signal?.throwIfAborted());
      }
    }
  } catch (error) {
    await client.query('SELECT pg_advisory_unlock_all()').catch(() => undefined);
    release();
    throw error;
  }
  return {
    check: async () => void (await client.query('SELECT 1')),
    release: async () => {
      if (released) return;
      await client.query('SELECT pg_advisory_unlock_all()').catch(() => undefined);
      release();
    },
  };
}

export function pgBackupDb(pool: Pool, { pollMs }: { pollMs?: number } = {}): BackupDb {
  return {
    lock: (signal) => tryBackupLock(pool, true, { signal, ...(pollMs && { pollMs }) }),
    lockRuns: () => tryBackupLock(pool, false),
    async snapshot() {
      const client = await lockingClient(pool);
      try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        // The transaction stays open, idle, for as long as the dump takes. `SET LOCAL`, for
        // those of the two the server has (`transaction_timeout` is from PostgreSQL 17).
        await client.query(
          `SELECT set_config(name, '0', true) FROM pg_settings
            WHERE name IN ('idle_in_transaction_session_timeout', 'transaction_timeout')`,
        );
        const { rows } = await client.query<{ id: string }>('SELECT pg_export_snapshot() AS id');
        const id = rows[0]?.id;
        if (!id || !/^[0-9A-F-]+$/i.test(id)) throw new Error('No snapshot was exported.');
        return {
          id,
          fileKeys: () => fileKeys(client),
          async appliedMigrations() {
            const applied = await client.query<{ tag: string }>(
              'SELECT tag FROM schema_migrations ORDER BY idx',
            );
            return applied.rows.map((row) => row.tag);
          },
          async workspaceId() {
            const found = await client.query<{ id: string }>('SELECT id FROM workspace LIMIT 1');
            return found.rows[0]?.id ?? null;
          },
          syncPosition: () => syncPosition(client),
          async release() {
            await client.query('ROLLBACK').catch(() => undefined);
            client.release(true);
          },
        };
      } catch (error) {
        client.release(true);
        throw error;
      }
    },
    async failStaleRuns() {
      await unlessMissing(() =>
        pool.query(
          `UPDATE backup_runs SET status = 'failed', error_code = 'INTERNAL', finished_at = now()
            WHERE status = 'running'`,
        ),
      );
    },
    async startRun(kind, version) {
      const id = randomUUID();
      const inserted = await unlessMissing(() =>
        pool.query(
          `INSERT INTO backup_runs (id, kind, status, version) VALUES ($1, $2, 'running', $3)`,
          [id, kind, version],
        ),
      );
      return inserted && id;
    },
    async succeedRun(id, fileName, bytes, skipped) {
      await pool.query(
        `UPDATE backup_runs SET status = 'succeeded', finished_at = now(), file_name = $2, bytes = $3,
           skipped_files = $4 WHERE id = $1`,
        [id, fileName, bytes, skipped],
      );
    },
    async failRun(id, errorCode) {
      await pool.query(
        `UPDATE backup_runs SET status = 'failed', finished_at = now(), error_code = $2 WHERE id = $1`,
        [id, errorCode],
      );
    },
    async pruneRuns() {
      await unlessMissing(() =>
        pool.query(
          `DELETE FROM backup_runs WHERE started_at < now() - interval '90 days'
              AND id IS DISTINCT FROM (SELECT id FROM backup_runs WHERE status = 'succeeded'
                                        ORDER BY started_at DESC LIMIT 1)`,
        ),
      );
    },
    async sizes() {
      const { rows } = await pool.query<{ database: string; uploads: string }>(
        `SELECT pg_database_size(current_database())::text AS database,
                COALESCE((SELECT sum(size) FROM
                  (SELECT DISTINCT storage_key, size FROM files) AS f), 0)::text AS uploads`,
      );
      return {
        databaseBytes: Number(rows[0]?.database),
        uploadsBytes: Number(rows[0]?.uploads),
      };
    },
    async workspaceId() {
      const found = await unlessMissing(() =>
        pool.query<{ id: string }>('SELECT id FROM workspace LIMIT 1'),
      );
      return found?.rows[0]?.id ?? null;
    },
    async serverMajor() {
      const { rows } = await pool.query<{ num: string }>(
        "SELECT current_setting('server_version_num') AS num",
      );
      return Math.floor(Number(rows[0]?.num) / 10_000);
    },
  };
}

/** What the schedule, the overdue rule and doctor need to know (§4.5). */
export async function backupHistory(pool: Pick<Pool, 'query'>): Promise<BackupHistory> {
  const workspace = await unlessMissing(() =>
    pool.query<{ id: string; created_at: Date }>('SELECT id, created_at FROM workspace LIMIT 1'),
  );
  const success = await unlessMissing(() =>
    pool.query<{ at: Date; skipped: number }>(
      `SELECT started_at AS at, skipped_files AS skipped FROM backup_runs
        WHERE status = 'succeeded' ORDER BY started_at DESC LIMIT 1`,
    ),
  );
  return {
    readable: success !== undefined,
    lastSuccess: success?.rows[0]?.at,
    lastSkipped: success?.rows[0]?.skipped ?? 0,
    workspaceCreatedAt: workspace?.rows[0]?.created_at,
    workspaceId: workspace?.rows[0]?.id,
  };
}

/** The time in a backup's name. */
export const stampTime = (stamp: string) =>
  new Date(stamp.replace(/^(....)(..)(..)T(..)(..)(..)Z$/, '$1-$2-$3T$4:$5:$6Z'));

/**
 * The newest backup file that is this workspace's, going by its manifest. A damaged or foreign file
 * (a volume kept from an earlier install) says nothing about this workspace's backups, and neither
 * does one named for the future.
 */
export async function newestOwnBackup(
  dir: string,
  workspaceId: string | undefined,
  now: Date,
  kind?: BackupKind,
) {
  if (!workspaceId) return undefined;
  for (const file of (await listBackups(dir)).reverse()) {
    const at = stampTime(file.stamp);
    if ((kind && file.kind !== kind) || at > now) continue;
    const manifest = await readManifest(path.join(dir, file.name));
    if (manifest?.workspaceId === workspaceId) return { ...file, at, manifest };
  }
  return undefined;
}

/**
 * The history with the newest automatic file of this workspace counted too, so a run that could
 * not be recorded is not made again at every start.
 */
export async function withFiles(
  history: BackupHistory,
  dir: string,
  now: Date,
): Promise<BackupHistory> {
  const at = (await newestOwnBackup(dir, history.workspaceId, now, 'auto'))?.at;
  if (!at || (history.lastSuccess && history.lastSuccess >= at)) return history;
  return { ...history, lastSuccess: at };
}

/**
 * Runs a job that unlinks uploads, unless a backup is copying them: then `undefined`, and the job
 * skips this run (SPEC-072 §4.4 step 1, AC-10). The signal aborts if the lock's connection drops:
 * from then on a backup may be copying, and the job must unlink nothing more.
 */
export async function unlessBackingUp<T>(
  pool: Pool,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T | undefined> {
  const client = await pool.connect();
  const lost = new AbortController();
  const onLost = () => lost.abort(new Error('The connection holding the uploads lock dropped.'));
  client.on('error', onLost);
  client.on('end', onLost);
  try {
    const { rows } = await client.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock_shared($1) AS locked',
      [LOCKS.backupFiles],
    );
    if (!rows[0]?.locked) return undefined;
    return await run(lost.signal);
  } finally {
    client.off('end', onLost);
    await client.query('SELECT pg_advisory_unlock_all()').catch(() => undefined);
    client.release(true);
  }
}
