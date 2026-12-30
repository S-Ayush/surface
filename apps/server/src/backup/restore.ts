/**
 * Restores a backup (SPEC-072 §4.6). Everything that can be wrong with the file or the server is
 * checked before anything changes. The database is then replaced in one transaction, so a load
 * that fails leaves it as it was.
 */
import { createHash } from 'node:crypto';
import { lstat, open, statfs, type FileHandle } from 'node:fs/promises';
import { BlockList, isIP } from 'node:net';
import path from 'node:path';
import { Readable } from 'node:stream';
import { keyOfHash, type BlobStore } from '../files/blob-store.js';
import { positionAfterRestore, resetSyncSql } from '../sync/repo.js';
import { loggableError } from '../executor/log-error.js';
import { SPACE_FLOOR_BYTES, type BackupLog } from './create.js';
import {
  DUMP_NAME,
  MANIFEST_NAME,
  manifestSchema,
  MAX_DUMP_BYTES,
  MAX_MANIFEST_BYTES,
  MAX_UPLOAD_BYTES,
  uploadKey,
  type Manifest,
} from './manifest.js';
import { connectionEnv, LoadError, ToolError, type PgTools } from './pg-tools.js';
import { readTarIndex, TarError, type TarEntry } from './tar.js';

/** `exitCode` 1: nothing changed. 2: it failed after the database was, or may have been, replaced. */
export class RestoreError extends Error {
  override name = 'RestoreError';
  constructor(
    message: string,
    readonly exitCode: 1 | 2 = 1,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/** Opens the restore's transaction and drops everything Surface owns. Extensions stay. */
export const LOAD_PROLOGUE = `BEGIN;
SET LOCAL client_min_messages = warning;
SET LOCAL lock_timeout = '60s';
DROP SCHEMA IF EXISTS pgboss CASCADE;
DO $surface$
DECLARE drops text[]; statement text;
BEGIN
  -- Each list is made whole before anything is dropped: a name read after a cascade has taken
  -- its object comes back as a number.
  SELECT array_agg(format('DROP %s IF EXISTS %s CASCADE',
           CASE c.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW'
             WHEN 'S' THEN 'SEQUENCE' WHEN 'f' THEN 'FOREIGN TABLE' ELSE 'TABLE' END,
           c.oid::regclass)) INTO drops
    FROM pg_class c
   WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
     -- An extension's objects stay; a column's own sequence goes with its table, and
     -- can't be dropped by itself.
     AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass
                      AND d.objid = c.oid
                      AND (d.deptype = 'e' OR (c.relkind = 'S' AND d.deptype IN ('a', 'i'))));
  FOREACH statement IN ARRAY coalesce(drops, '{}') LOOP EXECUTE statement; END LOOP;
  -- A newer version's, after a failed upgrade: every one was checked to be Surface's.
  SELECT array_agg(format('DROP ROUTINE IF EXISTS %s CASCADE', p.oid::regprocedure)) INTO drops
    FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace
     AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass
                      AND d.objid = p.oid AND d.deptype = 'e');
  FOREACH statement IN ARRAY coalesce(drops, '{}') LOOP EXECUTE statement; END LOOP;
  SELECT array_agg(format('DROP %s IF EXISTS %s CASCADE',
           CASE t.typtype WHEN 'd' THEN 'DOMAIN' ELSE 'TYPE' END, t.oid::regtype)) INTO drops
    FROM pg_type t
   WHERE t.typnamespace = 'public'::regnamespace AND t.typtype IN ('e', 'd')
     AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_type'::regclass
                      AND d.objid = t.oid AND d.deptype = 'e');
  FOREACH statement IN ARRAY coalesce(drops, '{}') LOOP EXECUTE statement; END LOOP;
END
$surface$;
`;

/** Marks the restore in the loaded database at once, so no server starts without seeing it. */
const MARK_RESTORE_SQL = `DO $surface$
BEGIN
  IF to_regclass('public.system_status') IS NOT NULL THEN
    INSERT INTO public.system_status (key, value) VALUES ('restore', '{}'::jsonb)
    ON CONFLICT (key) DO UPDATE SET updated_at = now();
  END IF;
END
$surface$;`;

/** `foreign` names what is there and isn't Surface's. */
export type Target = 'empty' | 'workspace' | { readonly foreign: readonly string[] };

export interface RestoreDb {
  /** The backup and uploads locks; `undefined` when a backup or another restore holds them. */
  lock(): Promise<{ release(): Promise<void> } | undefined>;
  /** Makes a server that starts now wait in front of its migrations. */
  holdMigrations(): Promise<() => Promise<void>>;
  /** Connections of a running Surface to this database. */
  runningConnections(): Promise<number>;
  target(): Promise<Target>;
  syncPosition(): Promise<number>;
  /** So that the daily jobs don't catch up at the next start. */
  recordRestore(): Promise<void>;
  serverMajor(): Promise<number>;
  /** Why a required extension can't be there, if it can't (E-5). */
  extensionProblem(): Promise<string | undefined>;
  migrate(): Promise<void>;
  fileKeys(): Promise<string[]>;
  counts(): Promise<{ people: number; issues: number }>;
  /** The `backup.restored` entry (SPEC-071 §4.2), in the restored database. */
  auditRestore(backupCreatedAt: string): Promise<void>;
}

export interface RestoreDeps {
  readonly db: RestoreDb;
  readonly tools: PgTools;
  readonly blobs: BlobStore;
  /** `<DATA_DIR>/backups`. */
  readonly dir: string;
  readonly uploads: string;
  readonly version: string;
  /** Tags of the migrations this build has. */
  readonly migrations: readonly string[];
  readonly log: BackupLog;
  readonly freeBytes?: (dir: string) => Promise<number>;
  /** Whether the database may be on the disk the uploads are on. Default: yes. */
  readonly databaseOnThisMachine?: boolean;
}

export interface RestoreResult {
  readonly version: string;
  readonly createdAt: string;
  readonly people: number;
  readonly issues: number;
  readonly files: number;
}

/** Loopback, private and link-local addresses: they may well be this machine or its disk. */
const NEARBY = new BlockList();
for (const [network, prefix] of [
  ['127.0.0.0', 8],
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['169.254.0.0', 16],
  ['100.64.0.0', 10],
] as const) {
  NEARBY.addSubnet(network, prefix, 'ipv4');
}
NEARBY.addAddress('::1', 'ipv6');
NEARBY.addSubnet('fc00::', 7, 'ipv6');
NEARBY.addSubnet('fe80::', 10, 'ipv6');

/**
 * False only for a database that is clearly elsewhere: a public address or a full domain name.
 * A socket, a bare name (a compose service) and `*.internal` or `*.local` can't be told apart
 * from this machine.
 */
export function databaseOnThisMachine(databaseUrl: string): boolean {
  let host: string;
  try {
    host = (connectionEnv(databaseUrl).PGHOST ?? '').replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    return true;
  }
  const family = isIP(host);
  if (family !== 0) return NEARBY.check(host, family === 4 ? 'ipv4' : 'ipv6');
  if (host === '' || host.startsWith('/') || !host.includes('.')) return true;
  return /\.(local|localhost|internal)\.?$/.test(host);
}

/** A name in the backups folder, or an absolute path (§4.6 step 1). */
export function backupPath(dir: string, file: string): string {
  if (path.isAbsolute(file)) return file;
  if (file !== path.basename(file) || file === '.' || file === '..') {
    throw new RestoreError('Give the name of a file in the backups folder, or an absolute path.');
  }
  return path.join(dir, file);
}

/**
 * One entry's bytes, read by position through the shared handle. Not `handle.createReadStream`:
 * destroying that stream (a tool that stops reading early) closes the handle.
 */
function region(handle: FileHandle, { offset, size }: TarEntry): Readable {
  async function* chunks() {
    for (let done = 0; done < size;) {
      const buffer = Buffer.alloc(Math.min(64 * 1024, size - done));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset + done);
      if (bytesRead === 0) throw damaged('it ends too early');
      done += bytesRead;
      yield buffer.subarray(0, bytesRead);
    }
  }
  return Readable.from(chunks(), { objectMode: false });
}

async function sha256(source: AsyncIterable<unknown>): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of source) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

export interface Archive {
  readonly manifest: Manifest;
  readonly dump: TarEntry;
  readonly uploads: readonly (TarEntry & { readonly key: string })[];
}

const damaged = (what: string) =>
  new RestoreError(`The backup file is damaged: ${what}. Nothing was changed.`);

/**
 * Reads the whole archive and changes nothing (§4.6 steps 2–4, E-6): only the three kinds of
 * entry, a manifest this version understands, and every hash as written.
 */
export async function checkArchive(
  handle: FileHandle,
  { version, migrations }: Pick<RestoreDeps, 'version' | 'migrations'>,
): Promise<Archive> {
  const entries = await readTarIndex(handle);
  const [first, ...rest] = entries;
  if (first?.name !== MANIFEST_NAME) {
    throw new RestoreError(
      'This is not a Surface backup: it has no manifest. Nothing was changed.',
    );
  }
  if (first.size > MAX_MANIFEST_BYTES) throw damaged('the manifest is too large');
  let json: unknown;
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of region(handle, first)) chunks.push(chunk as Buffer);
    json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw damaged('the manifest cannot be read');
  }
  // Before the strict parse: a newer format must say so, not "damaged".
  const field = (name: string): unknown =>
    typeof json === 'object' && json !== null ? Reflect.get(json, name) : undefined;
  const format = field('format');
  if (typeof format === 'number' && format > 1) {
    const by = manifestSchema.shape.version.safeParse(field('version')).data;
    throw new RestoreError(
      `This backup uses backup format ${format}. Surface ${version} reads format 1. Install ${by ?? 'the version that made it'} or newer, then restore. Nothing was changed.`,
    );
  }
  const parsed = manifestSchema.safeParse(json);
  if (!parsed.success) throw damaged('the manifest is not valid');
  const manifest = parsed.data;

  const known = new Set(migrations);
  if (manifest.migrations.some((tag) => !known.has(tag))) {
    throw new RestoreError(
      `This backup was made by Surface ${manifest.version}. This is ${version}. Install ${manifest.version} or newer, then restore. Nothing was changed.`,
    );
  }

  let dump: TarEntry | undefined;
  const uploads: (TarEntry & { key: string })[] = [];
  const seen = new Set<string>();
  for (const entry of rest) {
    const key = uploadKey(entry.name);
    if (seen.has(entry.name) || (entry.name !== DUMP_NAME && key === undefined)) {
      throw new RestoreError(
        `The backup file holds an unexpected entry: ${JSON.stringify(entry.name)}. Nothing was changed.`,
      );
    }
    seen.add(entry.name);
    if (entry.size > (key === undefined ? MAX_DUMP_BYTES : MAX_UPLOAD_BYTES)) {
      throw damaged('an entry is too large');
    }
    if (key === undefined) dump = entry;
    else uploads.push({ ...entry, key });
  }
  if (!dump) throw damaged('the database dump is missing');
  if (
    uploads.length !== manifest.uploads.count ||
    uploads.reduce((sum, entry) => sum + entry.size, 0) !== manifest.uploads.bytes
  ) {
    throw damaged('the uploads do not match the manifest');
  }
  if (
    dump.size !== manifest.dump.bytes ||
    (await sha256(region(handle, dump))) !== manifest.dump.sha256
  ) {
    throw damaged('the database dump does not match its checksum');
  }
  for (const entry of uploads) {
    if (!entry.key.endsWith(await sha256(region(handle, entry)))) {
      throw damaged('an upload does not match its checksum');
    }
  }
  return { manifest, dump, uploads };
}

const diskFree = async (dir: string) => {
  const stats = await statfs(dir);
  return stats.bavail * stats.bsize;
};

/** `dir`, or the nearest folder above it that exists: a new server has no data folder yet. */
async function existing(dir: string): Promise<string> {
  const found = await lstat(dir).catch(() => undefined);
  return found || path.dirname(dir) === dir ? dir : existing(path.dirname(dir));
}

/**
 * The uploads still missing, and the database when it may share their disk, which can't be seen
 * from here. With the bundled compose file it does.
 */
async function checkSpace(deps: RestoreDeps, { manifest, uploads }: Archive): Promise<void> {
  let needed = SPACE_FLOOR_BYTES;
  if (deps.databaseOnThisMachine !== false) needed += manifest.databaseBytes;
  for (const entry of uploads) {
    if ((await deps.blobs.stat(entry.key)) === undefined) needed += entry.size;
  }
  if ((await (deps.freeBytes ?? diskFree)(await existing(deps.uploads))) < needed) {
    throw new RestoreError(
      'Not enough free space for the database and the uploads. Nothing was changed. If the space is there (the database on another disk), add --skip-space-check.',
    );
  }
}

async function intact(blobs: BlobStore, key: string): Promise<boolean> {
  const found = await blobs.getStream(key);
  return found !== undefined && keyOfHash(await sha256(found.stream)) === key;
}

async function extractUploads(
  { blobs }: RestoreDeps,
  handle: FileHandle,
  uploads: Archive['uploads'],
): Promise<void> {
  for (const entry of uploads) {
    if (await intact(blobs, entry.key)) continue;
    const temp = await blobs.putStream(region(handle, entry));
    if (temp.key !== entry.key) {
      await blobs.discard(temp.tempPath);
      throw damaged('an upload changed while it was read');
    }
    await blobs.commit(temp.tempPath, temp.key);
  }
}

const STOP_FIRST = 'Surface is running. Stop it first: docker compose stop app.';

/** The checks on the database, all before anything is written (§4.6 steps 5 and 6). */
async function checkTarget({ db, tools }: RestoreDeps, replace: boolean): Promise<void> {
  if ((await db.runningConnections()) > 0) throw new RestoreError(STOP_FIRST);
  const server = await db.serverMajor();
  const client = await tools.major();
  if (server > client) {
    throw new RestoreError(
      `Your Postgres is ${server}. This image has tools for ${client} and older.`,
    );
  }
  const target = await db.target();
  if (typeof target === 'object') {
    const some = target.foreign.slice(0, 5).join(', ');
    throw new RestoreError(
      `This database holds things that aren't Surface's (${some}). Point DATABASE_URL at an empty database. Nothing was changed.`,
    );
  }
  if (target === 'workspace' && !replace) {
    throw new RestoreError(
      'This database already has a workspace. Add --replace to delete it and restore the backup.',
    );
  }
  const problem = await db.extensionProblem();
  if (problem !== undefined) throw new RestoreError(problem);
}

async function load(
  deps: RestoreDeps,
  handle: FileHandle,
  { dump, manifest }: Archive,
): Promise<void> {
  const release = await deps.db.holdMigrations();
  try {
    // Extracting can take a while: Surface may have been started meanwhile.
    if ((await deps.db.runningConnections()) > 0) throw new RestoreError(STOP_FIRST);
    // Read with Surface stopped: nothing hands out ids any more.
    const position = positionAfterRestore(manifest.syncPosition, await deps.db.syncPosition());
    await deps.tools.load(
      region(handle, dump),
      LOAD_PROLOGUE,
      `${resetSyncSql(position)}\n${MARK_RESTORE_SQL}`,
    );
  } catch (error) {
    if (!(error instanceof LoadError)) throw error;
    if (error.database === 'unchanged') {
      throw new RestoreError(
        `Loading the database failed, and it was not changed. ${error.message}`,
        1,
        { cause: error },
      );
    }
    throw new RestoreError(
      `Loading the database failed while it was being saved, so it may or may not have been replaced. Run the same command again with --replace. ${error.message}`,
      2,
      { cause: error },
    );
  } finally {
    await release();
  }
}

/** Steps 9, 11 and 12: the database is the backup's from here, so every failure is exit 2. */
async function finish(deps: RestoreDeps, manifest: Manifest): Promise<RestoreResult> {
  try {
    await deps.db.migrate();
    // Again, for a backup from before the table existed.
    await deps.db.recordRestore();
    const listed = new Set(await deps.db.fileKeys());
    for await (const key of deps.blobs.list()) {
      if (!listed.has(key)) await deps.blobs.delete(key);
    }
    const counts = await deps.db.counts();
    deps.log.info(
      {
        audit: true,
        event: 'backup.restored',
        backupVersion: manifest.version,
        backupCreatedAt: manifest.createdAt,
      },
      'backup restored',
    );
    // The restore is done whether or not it can be recorded, so it never fails over this.
    await deps.db.auditRestore(manifest.createdAt).catch((error: unknown) => {
      deps.log.warn({ err: loggableError(error) }, 'could not store the audit entry');
    });
    return {
      version: manifest.version,
      createdAt: manifest.createdAt,
      files: manifest.uploads.count,
      ...counts,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new RestoreError(
      `The database was replaced, but finishing the restore failed: ${reason}. Fix that, then run the same command again with --replace.`,
      2,
      { cause: error },
    );
  }
}

export async function restoreBackup(
  deps: RestoreDeps,
  file: string,
  { replace = false, skipSpaceCheck = false }: { replace?: boolean; skipSpaceCheck?: boolean } = {},
): Promise<RestoreResult> {
  const source = backupPath(deps.dir, file);
  const stats = await lstat(source).catch(() => undefined);
  if (!stats?.isFile()) {
    throw new RestoreError(`There is no backup file at ${source}. Nothing was changed.`);
  }
  // One handle for every read, so the file that was checked is the file that is restored.
  const handle = await open(source, 'r');
  try {
    let archive: Archive;
    try {
      archive = await checkArchive(handle, deps);
      await deps.tools.list(region(handle, archive.dump));
    } catch (error) {
      if (error instanceof TarError)
        throw new RestoreError(`${error.message} Nothing was changed.`);
      if (error instanceof ToolError) throw damaged(`the dump cannot be read. ${error.message}`);
      throw error;
    }

    if (!skipSpaceCheck) await checkSpace(deps, archive);

    const lock = await deps.db.lock();
    if (!lock)
      throw new RestoreError('A backup or another restore is running. Try again after it.');
    try {
      await checkTarget(deps, replace);
      // Names are content hashes, so this changes nothing the database shows yet.
      await extractUploads(deps, handle, archive.uploads);
      await load(deps, handle, archive);
      return await finish(deps, archive.manifest);
    } finally {
      await lock.release().catch(() => undefined);
    }
  } finally {
    await handle.close();
  }
}
