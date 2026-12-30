// SPEC-072 §4.4: AC-2, AC-3, E-1, E-2, E-7.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createBackup } from '../../src/backup/create.js';
import { manifestSchema } from '../../src/backup/manifest.js';
import { ToolError } from '../../src/backup/pg-tools.js';
import { readTarIndex } from '../../src/backup/tar.js';
import {
  deps,
  DUMP_BYTES,
  fakeDb,
  fakeTools,
  MIGRATIONS,
  workspace,
  writeUpload,
} from './fixtures.js';

const OLD = 'surface-auto-20261229T020000Z-v1.2.3.tar';
const NEW = 'surface-auto-20261230T020000Z-v1.2.3.tar';

async function contents(file: string) {
  const handle = await open(file, 'r');
  try {
    const bytes = readFileSync(file);
    return (await readTarIndex(handle)).map((entry) => ({
      name: entry.name,
      content: bytes.subarray(entry.offset, entry.offset + entry.size),
    }));
  } finally {
    await handle.close();
  }
}

describe('createBackup', () => {
  it('writes an owner-only file with the manifest, the dump and every upload', async () => {
    const at = workspace();
    const key = writeUpload(at.uploads, 'hello');
    const { db, runs, state } = fakeDb({ fileKeys: () => Promise.resolve([key]) });
    const result = await createBackup(deps(at, { db }), 'auto');

    expect(result).toMatchObject({ fileName: NEW, uploads: 1, skipped: 0 });
    expect(statSync(result.path).mode & 0o777).toBe(0o600);
    expect(readdirSync(at.dir)).toEqual([NEW]);
    const [manifest, dump, upload] = await contents(result.path);
    expect(manifestSchema.parse(JSON.parse(String(manifest?.content)))).toMatchObject({
      version: '1.2.3',
      migrations: MIGRATIONS,
      postgres: 17,
      dump: { bytes: DUMP_BYTES.length },
      uploads: { count: 1, bytes: 5 },
    });
    expect(dump).toEqual({ name: 'database.dump', content: DUMP_BYTES });
    expect(upload?.name).toBe(`uploads/${key}`);
    expect(String(upload?.content)).toBe('hello');
    expect(runs).toMatchObject([{ status: 'succeeded' }]);
    expect(state.locked).toBe(false);
  });

  it('backs up a workspace without uploads', async () => {
    const at = workspace();
    const result = await createBackup(deps(at), 'manual');
    expect((await contents(result.path)).map((e) => e.name)).toEqual([
      'manifest.json',
      'database.dump',
    ]);
  });

  it('counts missing and damaged uploads and leaves them out', async () => {
    const at = workspace();
    const good = writeUpload(at.uploads, 'good');
    const damaged = writeUpload(at.uploads, 'was this');
    writeFileSync(path.join(at.uploads, damaged), 'now that');
    const missing = `sha256/aa/bb/aabb${'0'.repeat(60)}`;
    const { db } = fakeDb({ fileKeys: () => Promise.resolve([good, damaged, missing]) });
    const result = await createBackup(deps(at, { db }), 'manual');
    expect(result).toMatchObject({ uploads: 1, skipped: 2 });
  });

  const failures = [
    [
      'the dump fails',
      'DUMP_FAILED',
      { tools: fakeTools({ dump: () => Promise.reject(new ToolError('pg_dump failed')) }) },
    ],
    [
      'the dump cannot be read back',
      'DUMP_FAILED',
      { tools: fakeTools({ list: () => Promise.reject(new ToolError('not an archive')) }) },
    ],
    [
      'the disk fills up',
      'NO_SPACE',
      {
        tools: fakeTools({
          dump: () => Promise.reject(Object.assign(new Error('full'), { code: 'ENOSPC' })),
        }),
      },
    ],
    ['there is too little space', 'NO_SPACE', { freeBytes: () => Promise.resolve(1024 ** 3) }],
    [
      'Postgres is newer than the tools',
      'POSTGRES_NEWER',
      { db: fakeDb({ serverMajor: () => Promise.resolve(18) }).db },
    ],
    [
      'the lock is lost on the way',
      'INTERNAL',
      {
        db: fakeDb({
          lock: () =>
            Promise.resolve({
              check: () => Promise.reject(new Error('connection lost')),
              release: () => Promise.resolve(),
            }),
        }).db,
      },
    ],
  ] as const;

  it.each(failures)(
    'keeps older backups and leaves nothing half made when %s',
    async (_, code, over) => {
      const at = workspace();
      writeFileSync(path.join(at.dir, OLD), 'an older good one');
      await expect(createBackup(deps(at, { retention: 1, ...over }), 'auto')).rejects.toMatchObject(
        {
          code,
        },
      );
      expect(readdirSync(at.dir)).toEqual([OLD]);
    },
  );

  it('records a failure with its code', async () => {
    const at = workspace();
    const { db, runs, state } = fakeDb();
    const tools = fakeTools({ dump: () => Promise.reject(new ToolError('pg_dump failed')) });
    await expect(createBackup(deps(at, { db, tools }), 'auto')).rejects.toThrow('pg_dump failed');
    expect(runs).toMatchObject([{ status: 'failed', errorCode: 'DUMP_FAILED' }]);
    expect(state.locked).toBe(false);
  });

  it('refuses to run beside another backup, without recording a failure', async () => {
    const at = workspace();
    const { db, runs, state } = fakeDb();
    state.locked = true;
    await expect(createBackup(deps(at, { db }), 'auto')).rejects.toMatchObject({
      code: 'BACKUP_RUNNING',
    });
    expect(runs).toEqual([]);
  });

  it('cleans up after a run that was killed', async () => {
    const at = workspace();
    const { db, runs } = fakeDb();
    runs.push({ id: 'killed', status: 'running' });
    writeFileSync(path.join(at.dir, `${OLD}.partial`), 'half');
    writeFileSync(path.join(at.dir, `${OLD}.dump.partial`), 'half');
    writeFileSync(path.join(at.dir, 'notes.partial'), 'not ours');
    await createBackup(deps(at, { db }), 'manual');
    expect(readdirSync(at.dir).sort()).toEqual([
      'notes.partial',
      'surface-manual-20261230T020000Z-v1.2.3.tar',
    ]);
    expect(runs[0]?.status).toBe('failed');
  });

  it('never replaces a file that has the same name', async () => {
    const at = workspace();
    writeFileSync(path.join(at.dir, NEW), 'the earlier one');
    const result = await createBackup(deps(at), 'auto');
    expect(result.fileName).toBe('surface-auto-20261230T020001Z-v1.2.3.tar');
    expect(readFileSync(path.join(at.dir, NEW), 'utf8')).toBe('the earlier one');
  });

  it('prunes old automatic files after an automatic backup only', async () => {
    const at = workspace();
    const yesterday = () => new Date('2026-12-29T02:00:00Z');
    await createBackup(deps(at, { now: yesterday }), 'auto');
    await createBackup(deps(at, { retention: 1 }), 'manual');
    expect(readdirSync(at.dir)).toContain(OLD);
    await createBackup(deps(at, { retention: 1 }), 'auto');
    expect(readdirSync(at.dir)).not.toContain(OLD);
    expect(readdirSync(at.dir)).toContain(NEW);
  });
});

describe('a backup that is stopped', () => {
  it('is recorded as aborted, not as a failure of the dump', async () => {
    const at = workspace();
    const stop = new AbortController();
    const { db, runs } = fakeDb();
    const tools = fakeTools({
      dump: () => {
        stop.abort();
        return Promise.reject(new ToolError('pg_dump was terminated'));
      },
    });
    const made = createBackup(deps(at, { db, tools }), 'auto', { signal: stop.signal });
    await expect(made).rejects.toMatchObject({ code: 'ABORTED' });
    expect(runs).toMatchObject([{ status: 'failed', errorCode: 'ABORTED' }]);
    expect(readdirSync(at.dir)).toEqual([]);
  });
});
