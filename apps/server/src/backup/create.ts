/**
 * Takes a backup (SPEC-072 §4.4), for the job and the CLI alike. The file gets its final name only
 * once it is whole and on disk; until then it ends in `.partial`, which nothing reads. A failure
 * removes only what this run made, and older backups are deleted only after a success.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { link, lstat, mkdir, open, rename, rm, statfs } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { keyOfHash } from '../files/blob-store.js';
import type { BackupKind } from '../db/schema/system.js';
import {
  DUMP_NAME,
  MANIFEST_NAME,
  MAX_SKIPPED_KEYS,
  uploadEntryName,
  type Manifest,
} from './manifest.js';
import { ToolError, type PgTools } from './pg-tools.js';
import { pruneBackups, strandedBackups } from './retention.js';
import { backupName, removePartials, type BackupDb } from './store.js';
import { strandedNote } from '../cli/doctor/checks.js';
import { tarWriter } from './tar.js';

export type BackupErrorCode =
  | 'BACKUP_RUNNING'
  | 'NO_SPACE'
  | 'POSTGRES_NEWER'
  | 'DUMP_FAILED'
  | 'WRITE_FAILED'
  | 'ABORTED'
  | 'INTERNAL';

export class BackupError extends Error {
  override name = 'BackupError';
  constructor(
    readonly code: BackupErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/** Free space that must stay after the backup (§4.4 step 3). */
export const SPACE_FLOOR_BYTES = 1024 ** 3;

/** What a backup needs free: the dump is on the volume twice for a moment. */
export const spaceNeeded = (sizes: { databaseBytes: number; uploadsBytes: number }) =>
  sizes.uploadsBytes + sizes.databaseBytes + SPACE_FLOOR_BYTES;

export interface BackupLog {
  info(object: object, message: string): void;
  warn(object: object, message: string): void;
  error(object: object, message: string): void;
}

export interface CreateBackupDeps {
  readonly db: BackupDb;
  readonly tools: PgTools;
  /** `<DATA_DIR>/backups`. */
  readonly dir: string;
  /** `<DATA_DIR>/uploads`. */
  readonly uploads: string;
  readonly version: string;
  readonly retention: number;
  readonly log: BackupLog;
  readonly now?: () => Date;
  readonly freeBytes?: (dir: string) => Promise<number>;
}

export interface BackupResult {
  readonly fileName: string;
  readonly path: string;
  readonly bytes: number;
  readonly uploads: number;
  /** Uploads the database lists that are gone or damaged on disk, so not in the file. */
  readonly skipped: number;
}

const diskFree = async (dir: string) => {
  const stats = await statfs(dir);
  return stats.bavail * stats.bsize;
};

const codeOf = (error: unknown): unknown =>
  typeof error === 'object' && error !== null ? Reflect.get(error, 'code') : undefined;

async function hashFile(file: string): Promise<{ sha256: string; bytes: number }> {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(file)) {
    const buffer = chunk as Buffer;
    hash.update(buffer);
    bytes += buffer.length;
  }
  return { sha256: hash.digest('hex'), bytes };
}

async function syncPath(target: string): Promise<void> {
  const handle = await open(target, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** A name no file has yet: a backup never replaces another. */
async function freeName(
  dir: string,
  kind: BackupKind,
  now: Date,
  version: string,
): Promise<string> {
  for (let second = 0; ; second++) {
    const name = backupName(kind, new Date(now.getTime() + second * 1000), version);
    const taken = await lstat(path.join(dir, name)).then(
      () => true,
      (error: unknown) => {
        if (codeOf(error) === 'ENOENT') return false;
        throw error;
      },
    );
    if (!taken) return name;
  }
}

/** Moves the finished file to its name, refusing to replace one. */
async function publish(partial: string, final: string): Promise<void> {
  try {
    await link(partial, final);
  } catch (error) {
    // Some volumes have no hard links; the name was free and we hold the lock.
    if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes(String(codeOf(error)))) throw error;
    await rename(partial, final);
    return;
  }
  await rm(partial, { force: true });
}

interface Upload {
  readonly key: string;
  readonly file: string;
  readonly bytes: number;
}

/** The files to copy: what the database lists, is on disk and still matches its name. */
async function intactUploads(
  deps: CreateBackupDeps,
  keys: readonly string[],
  signal: AbortSignal | undefined,
) {
  const found: Upload[] = [];
  const skipped: string[] = [];
  let missing = 0;
  for (const key of keys) {
    signal?.throwIfAborted();
    const file = path.join(deps.uploads, ...key.split('/'));
    const stats = await lstat(file).catch((error: unknown) => {
      if (codeOf(error) === 'ENOENT') return undefined;
      throw error;
    });
    if (!stats?.isFile()) {
      missing++;
      skipped.push(key);
      continue;
    }
    const { sha256, bytes } = await hashFile(file);
    // A damaged file would make the whole archive fail its checks at restore.
    if (keyOfHash(sha256) !== key) skipped.push(key);
    else found.push({ key, file, bytes });
  }
  if (skipped.length > 0) {
    deps.log.warn(
      {
        missing,
        damaged: skipped.length - missing,
        storageKeys: skipped.slice(0, MAX_SKIPPED_KEYS),
      },
      'backup leaves out uploads that are missing or damaged',
    );
  }
  return { found, skipped };
}

async function writeArchive(
  deps: CreateBackupDeps,
  files: { partial: string; dump: string },
  createdAt: Date,
  signal: AbortSignal | undefined,
): Promise<{ uploads: number; skipped: number; workspace: boolean }> {
  const { db, tools } = deps;
  const sizes = await db.sizes();
  const free = await (deps.freeBytes ?? diskFree)(deps.dir);
  if (free < spaceNeeded(sizes)) {
    throw new BackupError(
      'NO_SPACE',
      await withStranded(
        deps,
        'Not enough free space for a backup. Free up space, lower BACKUP_RETENTION or grow the volume.',
      ),
    );
  }
  const server = await db.serverMajor();
  const client = await tools.major();
  if (server > client) {
    throw new BackupError(
      'POSTGRES_NEWER',
      `Your Postgres is ${server}. This image has tools for ${client} and older.`,
    );
  }

  // One snapshot for the dump and for what it refers to: a delete meanwhile can't part them.
  const snapshot = await db.snapshot();
  let read: { keys: string[]; migrations: string[]; workspace: string | null; position: number };
  try {
    const dump = await open(files.dump, 'wx', 0o600);
    try {
      await tools.dump(dump.fd, snapshot.id, signal);
      await dump.sync();
    } finally {
      await dump.close();
    }
    read = {
      keys: await snapshot.fileKeys(),
      migrations: await snapshot.appliedMigrations(),
      workspace: await snapshot.workspaceId(),
      position: await snapshot.syncPosition(),
    };
  } finally {
    await snapshot.release();
  }
  signal?.throwIfAborted();
  await tools.list(createReadStream(files.dump));
  const dumped = await hashFile(files.dump);

  const { found, skipped } = await intactUploads(deps, read.keys, signal);
  const manifest: Manifest = {
    format: 1,
    createdAt: createdAt.toISOString(),
    version: deps.version,
    migrations: read.migrations,
    postgres: server,
    databaseBytes: sizes.databaseBytes,
    syncPosition: read.position,
    workspaceId: read.workspace,
    skipped: skipped.length,
    skippedKeys: skipped.slice(0, MAX_SKIPPED_KEYS),
    dump: dumped,
    uploads: { count: found.length, bytes: found.reduce((sum, file) => sum + file.bytes, 0) },
  };

  const archive = await open(files.partial, 'wx', 0o600);
  try {
    const tar = tarWriter(archive);
    const json = Buffer.from(`${JSON.stringify(manifest)}\n`);
    await tar.add(MANIFEST_NAME, json.length, Readable.from([json]));
    await tar.add(DUMP_NAME, dumped.bytes, createReadStream(files.dump));
    for (const file of found) {
      signal?.throwIfAborted();
      await tar.add(uploadEntryName(file.key), file.bytes, createReadStream(file.file));
    }
    await tar.finish();
    await archive.sync();
  } finally {
    await archive.close();
  }
  return { uploads: found.length, skipped: skipped.length, workspace: read.workspace !== null };
}

/** `message`, and what takes up space that Surface will never free by itself. */
async function withStranded({ db, dir }: CreateBackupDeps, message: string): Promise<string> {
  const note = await db
    .workspaceId()
    .then((id) => strandedBackups(dir, id))
    .then(strandedNote)
    .catch(() => undefined);
  return note ? `${message} ${note}` : message;
}

function failureOf(error: unknown): BackupError {
  if (error instanceof BackupError) return error;
  const code = codeOf(error);
  const message = error instanceof Error ? error.message : String(error);
  if (code === 'ENOSPC' || code === 'EDQUOT' || /No space left on device/.test(message)) {
    return new BackupError('NO_SPACE', 'The disk filled up during the backup. Free up space.', {
      cause: error,
    });
  }
  if (error instanceof ToolError) return new BackupError('DUMP_FAILED', message, { cause: error });
  if (typeof code === 'string' && /^E[A-Z]+$/.test(code)) {
    return new BackupError(
      'WRITE_FAILED',
      `Could not write the backup (${code}). Check that the backups folder is writable.`,
      { cause: error },
    );
  }
  return new BackupError('INTERNAL', 'The backup failed. See the server log.', { cause: error });
}

export async function createBackup(
  deps: CreateBackupDeps,
  kind: BackupKind,
  { signal }: { signal?: AbortSignal } = {},
): Promise<BackupResult> {
  const { db, dir, log } = deps;
  const lock = await db.lock(signal);
  if (!lock) throw new BackupError('BACKUP_RUNNING', 'Another backup or restore is running.');
  try {
    await db.failStaleRuns();
    const runId = await db.startRun(kind, deps.version);
    if (runId === undefined) log.warn({}, 'no backup_runs table yet: this run is not recorded');
    let result: BackupResult;
    let workspace: boolean;
    const made: string[] = [];
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await removePartials(dir);
      const now = (deps.now ?? (() => new Date()))();
      const fileName = await freeName(dir, kind, now, deps.version);
      const final = path.join(dir, fileName);
      const files = { partial: `${final}.partial`, dump: `${final}.dump.partial` };
      made.push(files.partial, files.dump);
      const { workspace: found, ...counts } = await writeArchive(deps, files, now, signal);
      workspace = found;
      // Without the lock, a file job may have deleted uploads under us.
      await lock.check();
      const { size } = await lstat(files.partial);
      await publish(files.partial, final);
      made.push(final);
      await syncPath(dir);
      await rm(files.dump, { force: true });
      result = { fileName, path: final, bytes: size, ...counts };
    } catch (error) {
      for (const file of made) await rm(file, { force: true }).catch(() => undefined);
      // However a stopped run broke, it was stopped: a shutdown is not a failing dump.
      const failure = signal?.aborted
        ? new BackupError('ABORTED', 'The backup was stopped before it finished.', {
            cause: error,
          })
        : failureOf(error);
      if (failure.code === 'NO_SPACE' && failure.cause) {
        // The disk filled up on the way: the partial files are gone, so this counts the rest.
        failure.message = await withStranded(deps, failure.message);
      }
      if (runId !== undefined) {
        await db
          .failRun(runId, failure.code)
          .catch((err: unknown) => log.warn({ err }, 'could not record the failed backup'));
      }
      throw failure;
    }
    // The file is good from here on: nothing below may undo it or fail the backup.
    try {
      if (runId !== undefined) {
        await db.succeedRun(runId, result.fileName, result.bytes, result.skipped);
      }
      // A database without a workspace may have lost it: nothing is pushed out (§4.4 step 8).
      if (kind === 'auto' && !workspace) {
        log.warn({}, 'old backups are kept: this one has no workspace');
      } else if (kind === 'auto') {
        const deleted = await pruneBackups(dir, deps.retention, result.fileName);
        if (deleted.length > 0) log.info({ deleted: deleted.length }, 'deleted old backups');
      }
      await db.pruneRuns();
    } catch (err) {
      log.warn({ err }, 'the backup was made, but recording or pruning failed');
    }
    log.info(
      { fileName: result.fileName, bytes: result.bytes, uploads: result.uploads },
      'backup made',
    );
    return result;
  } finally {
    await lock.release();
  }
}
