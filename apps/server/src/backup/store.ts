/**
 * Where backups are kept (SPEC-072 §4.3) and what the database records about them (§4.2): the
 * file names, the `backup_runs` rows and the locks.
 */
import { randomUUID } from 'node:crypto';
import { lstat, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import type { PoolClient } from 'pg';
import type { BackupKind } from '../db/schema/system.js';
import { LOCKS } from '../db/locks.js';
import type { Pool } from '../db/pool.js';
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

export interface BackupLock {
  /** Throws if the lock's connection is gone, and the lock with it. */
  check(): Promise<void>;
  release(): Promise<void>;
}

export interface BackupDb {
  /** `undefined` when another backup or restore holds the lock. Waits for running file jobs. */
  lock(): Promise<BackupLock | undefined>;
  /** Marks `running` rows of killed runs as failed. Only while holding the lock. */
  failStaleRuns(): Promise<void>;
  /** The new row's id, or `undefined` on a database from before the table existed. */
  startRun(kind: BackupKind, version: string): Promise<string | undefined>;
  succeedRun(id: string, fileName: string, bytes: number): Promise<void>;
  failRun(id: string, errorCode: string): Promise<void>;
  /** Deletes rows older than 90 days, except the newest success. */
  pruneRuns(): Promise<void>;
  sizes(): Promise<{ databaseBytes: number; uploadsBytes: number }>;
  serverMajor(): Promise<number>;
  appliedMigrations(): Promise<string[]>;
  /** The storage key of every file the database knows. */
  fileKeys(): Promise<string[]>;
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

export function pgBackupDb(pool: Pool): BackupDb {
  return {
    async lock() {
      const client = await lockingClient(pool);
      try {
        const { rows } = await client.query<{ locked: boolean }>(
          'SELECT pg_try_advisory_lock($1) AS locked',
          [LOCKS.backup],
        );
        if (!rows[0]?.locked) {
          client.release(true);
          return undefined;
        }
        await client.query('SELECT pg_advisory_lock($1)', [LOCKS.backupFiles]);
      } catch (error) {
        client.release(true);
        throw error;
      }
      return {
        check: async () => void (await client.query('SELECT 1')),
        release: async () => {
          await client.query('SELECT pg_advisory_unlock_all()').catch(() => undefined);
          client.release(true);
        },
      };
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
    async succeedRun(id, fileName, bytes) {
      await pool.query(
        `UPDATE backup_runs SET status = 'succeeded', finished_at = now(), file_name = $2, bytes = $3
          WHERE id = $1`,
        [id, fileName, bytes],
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
    async serverMajor() {
      const { rows } = await pool.query<{ num: string }>(
        "SELECT current_setting('server_version_num') AS num",
      );
      return Math.floor(Number(rows[0]?.num) / 10_000);
    },
    async appliedMigrations() {
      const { rows } = await pool.query<{ tag: string }>(
        'SELECT tag FROM schema_migrations ORDER BY idx',
      );
      return rows.map((row) => row.tag);
    },
    async fileKeys() {
      const { rows } = await pool.query<{ storage_key: string }>(
        'SELECT DISTINCT storage_key FROM files ORDER BY storage_key',
      );
      return rows.map((row) => row.storage_key);
    },
  };
}

/** What the schedule, the overdue rule and doctor need to know (§4.5). */
export async function backupHistory(pool: Pick<Pool, 'query'>): Promise<BackupHistory> {
  const workspace = await unlessMissing(() =>
    pool.query<{ created_at: Date }>('SELECT created_at FROM workspace LIMIT 1'),
  );
  const success = await unlessMissing(() =>
    pool.query<{ at: Date | null }>(
      "SELECT max(started_at) AS at FROM backup_runs WHERE status = 'succeeded'",
    ),
  );
  return {
    lastSuccess: success?.rows[0]?.at ?? undefined,
    workspaceCreatedAt: workspace?.rows[0]?.created_at,
  };
}

/**
 * Runs a job that unlinks uploads, unless a backup is copying them: then `undefined`, and the job
 * skips this run (SPEC-072 §4.4 step 1, AC-10).
 */
export async function unlessBackingUp<T>(
  pool: Pool,
  run: () => Promise<T>,
): Promise<T | undefined> {
  const client = await lockingClient(pool);
  try {
    const { rows } = await client.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock_shared($1) AS locked',
      [LOCKS.backupFiles],
    );
    if (!rows[0]?.locked) return undefined;
    return await run();
  } finally {
    await client.query('SELECT pg_advisory_unlock_all()').catch(() => undefined);
    client.release(true);
  }
}
