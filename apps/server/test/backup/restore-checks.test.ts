// SPEC-072 §4.6: AC-6, E-4, E-5, E-6, E-7, and what is left behind when a restore fails.
import { existsSync, mkdirSync, readFileSync, truncateSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { createBackup } from '../../src/backup/create.js';
import { LoadError } from '../../src/backup/pg-tools.js';
import {
  databaseOnThisMachine,
  restoreBackup,
  type RestoreDb,
  type RestoreDeps,
} from '../../src/backup/restore.js';
import { readTarIndex, tarWriter } from '../../src/backup/tar.js';
import { blobKey, localBlobStore } from '../../src/files/blob-store.js';
import {
  deps,
  fakeDb,
  fakeTools,
  MIGRATIONS,
  quietLog,
  workspace,
  writeUpload,
} from './fixtures.js';

/** A real archive of one upload, made by `createBackup`, and an empty server to restore it on. */
async function archive(uploads = ['hello']) {
  const source = workspace();
  const keys = uploads.map((content) => writeUpload(source.uploads, content));
  const { db } = fakeDb({ fileKeys: () => Promise.resolve(keys) });
  const made = await createBackup(deps(source, { db }), 'manual');
  return { ...made, keys, target: workspace() };
}

function server(
  made: Awaited<ReturnType<typeof archive>>,
  db: Partial<RestoreDb> = {},
  over: Partial<RestoreDeps> = {},
) {
  const load = vi.fn((dump: Readable) => {
    dump.destroy();
    return Promise.resolve();
  });
  const migrate = vi.fn(() => Promise.resolve());
  const blobs = localBlobStore(made.target.uploads);
  const restoreDeps: RestoreDeps = {
    db: {
      lock: () => Promise.resolve({ release: () => Promise.resolve() }),
      holdMigrations: () => Promise.resolve(() => Promise.resolve()),
      runningConnections: () => Promise.resolve(0),
      target: () => Promise.resolve('empty'),
      serverMajor: () => Promise.resolve(17),
      extensionProblem: () => Promise.resolve(undefined),
      syncPosition: () => Promise.resolve(7),
      recordRestore: () => Promise.resolve(),
      auditRestore: () => Promise.resolve(),
      migrate,
      fileKeys: () => Promise.resolve(made.keys),
      counts: () => Promise.resolve({ people: 2, issues: 3 }),
      ...db,
    },
    tools: fakeTools({ load }),
    blobs,
    dir: made.target.dir,
    uploads: made.target.uploads,
    version: '1.2.3',
    migrations: MIGRATIONS,
    log: quietLog,
    freeBytes: () => Promise.resolve(10 * 1024 ** 3),
    ...over,
  };
  return { deps: restoreDeps, load, migrate, blobs };
}

async function keysOf(blobs: ReturnType<typeof localBlobStore>) {
  const keys: string[] = [];
  for await (const key of blobs.list()) keys.push(key);
  return keys;
}

/** The archive's entries written again, changed by `change`. */
async function rewrite(
  file: string,
  change: (entries: { name: string; content: Buffer }[]) => { name: string; content: Buffer }[],
) {
  const bytes = readFileSync(file);
  const source = await open(file, 'r');
  const entries = (await readTarIndex(source)).map((e) => ({
    name: e.name,
    content: Buffer.from(bytes.subarray(e.offset, e.offset + e.size)),
  }));
  await source.close();
  const out = await open(file, 'w');
  const tar = tarWriter(out);
  for (const { name, content } of change(entries)) {
    await tar.add(name, content.length, Readable.from([content]));
  }
  await tar.finish();
  await out.close();
}

const manifestWith = (changes: object) => (entries: { name: string; content: Buffer }[]) =>
  entries.map((e) =>
    e.name === 'manifest.json'
      ? {
          name: e.name,
          content: Buffer.from(JSON.stringify({ ...JSON.parse(String(e.content)), ...changes })),
        }
      : e,
  );

describe('surface restore', () => {
  it('loads the dump, puts the files back and migrates', async () => {
    const made = await archive();
    const { deps: at, load, migrate, blobs } = server(made);
    const orphan = await blobs.put(Buffer.from('not in the restored database'));
    const result = await restoreBackup(at, made.path);
    expect(result).toMatchObject({ version: '1.2.3', people: 2, issues: 3, files: 1 });
    expect(load.mock.calls[0]).toMatchObject([
      expect.anything(),
      expect.stringMatching(/^BEGIN;/),
      expect.stringContaining('TRUNCATE public.sync_log'),
    ]);
    // Past the backup's position (41) and the replaced one (7), and marked in the same commit.
    expect(load.mock.calls[0]).toContainEqual(expect.stringContaining('1000041'));
    expect(load.mock.calls[0]).toContainEqual(expect.stringContaining("VALUES ('restore'"));
    expect(migrate).toHaveBeenCalledOnce();
    expect(await keysOf(blobs)).toEqual(made.keys);
    expect(await blobs.stat(orphan)).toBeUndefined();
  });

  it('records the restore in the audit log, after the migrations (SPEC-071 §4.2)', async () => {
    const made = await archive();
    const auditRestore = vi.fn((_createdAt: string) => Promise.resolve());
    const { deps: at, migrate } = server(made, { auditRestore });
    const result = await restoreBackup(at, made.path);
    expect(auditRestore.mock.calls).toEqual([[result.createdAt]]);
    expect(auditRestore.mock.invocationCallOrder[0]).toBeGreaterThan(
      migrate.mock.invocationCallOrder[0] ?? Infinity,
    );
  });

  it('keeps a restore whose audit entry can’t be stored', async () => {
    const made = await archive();
    const { deps: at } = server(made, {
      auditRestore: () => Promise.reject(new Error('no space left')),
    });
    await expect(restoreBackup(at, made.path)).resolves.toMatchObject({ people: 2 });
  });

  it('restores a backup without uploads, by its name in the backups folder', async () => {
    const made = await archive([]);
    writeFileSync(path.join(made.target.dir, made.fileName), readFileSync(made.path));
    const { deps: at } = server(made);
    await expect(restoreBackup(at, made.fileName)).resolves.toMatchObject({ files: 0 });
  });

  async function refused(
    made: Awaited<ReturnType<typeof archive>>,
    message: RegExp,
    db: Partial<RestoreDb> = {},
    over: Partial<RestoreDeps> = {},
    options: { replace?: boolean } = {},
  ) {
    const { deps: at, load, migrate, blobs } = server(made, db, over);
    await expect(restoreBackup(at, made.path, options)).rejects.toMatchObject({
      exitCode: 1,
      message: expect.stringMatching(message) as string,
    });
    expect(load).not.toHaveBeenCalled();
    expect(migrate).not.toHaveBeenCalled();
    expect(await keysOf(blobs)).toEqual([]);
  }

  it.each([
    ['Surface is running', { runningConnections: () => Promise.resolve(1) }, /Stop it first/],
    ['there is a workspace', { target: () => Promise.resolve('workspace' as const) }, /--replace/],
    ['Postgres is newer', { serverMajor: () => Promise.resolve(18) }, /Your Postgres is 18/],
    [
      'an extension is missing',
      { extensionProblem: () => Promise.resolve('pg_trgm is not available') },
      /pg_trgm/,
    ],
    ['a backup is running', { lock: () => Promise.resolve(undefined) }, /is running/],
  ])('refuses when %s', async (_, db, message) => {
    await refused(await archive(), message, db);
  });

  it('replaces a workspace only with --replace, and never another program’s tables', async () => {
    const made = await archive();
    const workspaceThere = { target: () => Promise.resolve('workspace' as const) };
    const { deps: at } = server(made, workspaceThere);
    await expect(restoreBackup(at, made.path, { replace: true })).resolves.toBeDefined();
    await refused(
      await archive(),
      /aren't Surface's \(public\.orders\)/,
      { target: () => Promise.resolve({ foreign: ['public.orders'] }) },
      {},
      { replace: true },
    );
  });

  it('refuses when the database does not fit', async () => {
    const made = await archive([]);
    await rewrite(made.path, manifestWith({ databaseBytes: 20 * 1024 ** 3 }));
    await refused(made, /free space/);
  });

  it('restores a backup whose manifest holds fields this version does not know', async () => {
    const made = await archive();
    await rewrite(made.path, (entries) =>
      entries.map((e) => {
        if (e.name !== 'manifest.json') return e;
        const manifest = JSON.parse(String(e.content)) as { dump: object; uploads: object };
        const later = {
          ...manifest,
          compression: 'zstd',
          dump: { ...manifest.dump, blocks: 3 },
          uploads: { ...manifest.uploads, previews: 1 },
          skippedKeys: Array.from({ length: 500 }, () => made.keys[0]),
        };
        return { name: e.name, content: Buffer.from(JSON.stringify(later)) };
      }),
    );
    const { deps: at } = server(made);
    await expect(restoreBackup(at, made.path)).resolves.toMatchObject({ files: 1 });
  });

  it('says so when the format is newer, and which version to install', async () => {
    const made = await archive();
    await rewrite(made.path, manifestWith({ format: 2, version: '2.0.0', dump: 'elsewhere' }));
    await refused(made, /uses backup format 2.*Surface 1\.2\.3 reads format 1.*2\.0\.0 or newer/);
  });

  it('refuses a backup from a newer version', async () => {
    const made = await archive();
    await rewrite(made.path, manifestWith({ version: '1.9.0', migrations: ['0099_later'] }));
    await refused(made, /made by Surface 1\.9\.0\. This is 1\.2\.3\. Install 1\.9\.0 or newer/);
  });

  it('refuses when the uploads do not fit', async () => {
    await refused(await archive(), /free space/, {}, { freeBytes: () => Promise.resolve(1) });
  });

  it('leaves the database out of the space needed when it is on another machine', async () => {
    const made = await archive([]);
    await rewrite(made.path, manifestWith({ databaseBytes: 20 * 1024 ** 3 }));
    const { deps: at } = server(made, {}, { databaseOnThisMachine: false });
    await expect(restoreBackup(at, made.path)).resolves.toBeDefined();
  });

  it('skips the space check only when told to', async () => {
    const made = await archive([]);
    const { deps: at } = server(made, {}, { freeBytes: () => Promise.resolve(1) });
    await expect(restoreBackup(at, made.path)).rejects.toThrow('--skip-space-check');
    await expect(restoreBackup(at, made.path, { skipSpaceCheck: true })).resolves.toBeDefined();
  });

  it.each([
    ['db', true],
    ['localhost', true],
    ['127.0.0.1', true],
    ['[::1]', true],
    ['host.docker.internal', true],
    ['172.18.0.2', true],
    ['10.0.0.5', true],
    ['db.example.com', false],
    ['203.0.113.7', false],
  ])('takes a database at %s as possibly on this disk: %s', (host, expected) => {
    expect(databaseOnThisMachine(`postgres://u:p@${host}:5432/surface`)).toBe(expected);
  });

  it('measures the space on a new server, before the data folder exists', async () => {
    const made = await archive();
    const root = made.target.dir;
    const measured: string[] = [];
    const freeBytes = (dir: string) => {
      measured.push(dir);
      return Promise.resolve(10 * 1024 ** 3);
    };
    const { deps: at } = server(made, {}, { uploads: `${root}/new/data/uploads`, freeBytes });
    await restoreBackup(at, made.path);
    expect(measured).toEqual([root]);
  });

  const flip = (file: string, needle: string) => {
    const bytes = readFileSync(file);
    const at = bytes.indexOf(needle);
    bytes[at] = (bytes[at] ?? 0) ^ 1;
    writeFileSync(file, bytes);
  };

  it.each([
    ['cut short', (file: string) => truncateSync(file, 1500), /ends too early/],
    ['changed in the dump', (file: string) => flip(file, 'PGDMP'), /dump does not match/],
    ['changed in an upload', (file: string) => flip(file, 'hello'), /upload does not match/],
    [
      'a renamed .sql',
      (file: string) => writeFileSync(file, 'DROP TABLE users;\n'.repeat(200)),
      /damaged|incomplete/,
    ],
  ])('refuses a file that is %s', async (_, damage, message) => {
    const made = await archive();
    damage(made.path);
    await refused(made, message);
  });

  it.each([
    '../../etc/passwd',
    '/etc/passwd',
    'uploads/../manifest.json',
    `uploads/${blobKey(Buffer.from('x'))}/../../x`,
    'uploads/tmp/a',
    'database.dump',
  ])('refuses an archive with the entry %j', async (name) => {
    const made = await archive();
    await rewrite(made.path, (entries) => [...entries, { name, content: Buffer.from('x') }]);
    await refused(made, /unexpected entry/);
  });

  it('refuses a manifest that does not match the entries', async () => {
    const made = await archive();
    await rewrite(made.path, (entries) => entries.filter((e) => !e.name.startsWith('uploads/')));
    await refused(made, /do not match the manifest/);
  });

  it('refuses a dump pg_restore cannot read', async () => {
    const made = await archive();
    const list = (dump: Readable) => {
      dump.destroy();
      return Promise.reject(new (class extends Error {})('broken'));
    };
    const { deps: at, load } = server(made);
    await expect(restoreBackup({ ...at, tools: { ...at.tools, list } }, made.path)).rejects.toThrow(
      'broken',
    );
    expect(load).not.toHaveBeenCalled();
  });

  it.each([
    ['unchanged', 1],
    ['unknown', 2],
  ] as const)('exits by what the database is after a load fails (%s)', async (state, exitCode) => {
    const made = await archive();
    const load = () => Promise.reject(new LoadError('psql failed', state));
    const { deps: at, migrate } = server(made, {}, { tools: fakeTools({ load }) });
    await expect(restoreBackup(at, made.path)).rejects.toMatchObject({ exitCode });
    expect(migrate).not.toHaveBeenCalled();
  });

  it('exits 2 when the migrations fail after the database was replaced', async () => {
    const made = await archive();
    const { deps: at } = server(made, { migrate: () => Promise.reject(new Error('no')) });
    await expect(restoreBackup(at, made.path)).rejects.toMatchObject({
      exitCode: 2,
      message: expect.stringContaining('--replace') as string,
    });
  });

  it('takes only a plain name or an absolute path, and only a regular file', async () => {
    const made = await archive();
    const { deps: at } = server(made);
    await expect(restoreBackup(at, '../x.tar')).rejects.toThrow('absolute path');
    mkdirSync(path.join(made.target.dir, 'folder.tar'));
    await expect(restoreBackup(at, 'folder.tar')).rejects.toThrow('no backup file');
    expect(existsSync(made.path)).toBe(true);
  });
});
