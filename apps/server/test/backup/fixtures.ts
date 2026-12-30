// Fakes for the backup tests: an in-memory `backup_runs` and tools that "dump" fixed bytes, over
// real files in a temporary folder.
import { mkdirSync, mkdtempSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { CreateBackupDeps } from '../../src/backup/create.js';
import type { PgTools } from '../../src/backup/pg-tools.js';
import type { BackupDb } from '../../src/backup/store.js';
import { blobKey } from '../../src/files/blob-store.js';

export const DUMP_BYTES = Buffer.from('PGDMP a pretend custom-format dump');
export const MIGRATIONS = ['0000_extensions', '0001_executor_outbox'];

export function fakeTools(overrides: Partial<PgTools> = {}): PgTools {
  return {
    major: () => Promise.resolve(17),
    dump: (fd) => {
      writeSync(fd, DUMP_BYTES);
      return Promise.resolve();
    },
    list: (dump) => {
      dump.destroy();
      return Promise.resolve();
    },
    load: () => Promise.resolve(),
    ...overrides,
  };
}

export interface Run {
  id: string;
  status: 'running' | 'succeeded' | 'failed';
  errorCode?: string;
}

/** What the dump's snapshot sees. */
export interface Seen {
  fileKeys?: () => Promise<string[]>;
  appliedMigrations?: () => Promise<string[]>;
  workspaceId?: () => Promise<string | null>;
}

export function fakeDb({
  fileKeys = () => Promise.resolve([]),
  appliedMigrations = () => Promise.resolve(MIGRATIONS),
  workspaceId = () => Promise.resolve('01930000-0000-7000-8000-000000000001'),
  ...overrides
}: Partial<BackupDb> & Seen = {}) {
  const runs: Run[] = [];
  const state = { locked: false };
  const find = (id: string) => {
    const run = runs.find((r) => r.id === id);
    if (!run) throw new Error('no such run');
    return run;
  };
  const db: BackupDb = {
    lockRuns: () => db.lock(),
    snapshot: () =>
      Promise.resolve({
        id: '00000003-0000001B-1',
        fileKeys,
        appliedMigrations,
        workspaceId,
        syncPosition: () => Promise.resolve(41),
        release: () => Promise.resolve(),
      }),
    lock: () => {
      if (state.locked) return Promise.resolve(undefined);
      state.locked = true;
      return Promise.resolve({
        check: () => Promise.resolve(),
        release: () => {
          state.locked = false;
          return Promise.resolve();
        },
      });
    },
    failStaleRuns: () => {
      for (const run of runs) if (run.status === 'running') run.status = 'failed';
      return Promise.resolve();
    },
    startRun: () => {
      const id = String(runs.length + 1);
      runs.push({ id, status: 'running' });
      return Promise.resolve(id);
    },
    succeedRun: (id) => {
      find(id).status = 'succeeded';
      return Promise.resolve();
    },
    failRun: (id, errorCode) => {
      Object.assign(find(id), { status: 'failed', errorCode });
      return Promise.resolve();
    },
    pruneRuns: () => Promise.resolve(),
    sizes: () => Promise.resolve({ databaseBytes: 1000, uploadsBytes: 1000 }),
    serverMajor: () => Promise.resolve(17),
    workspaceId: () => Promise.resolve('01930000-0000-7000-8000-000000000001'),
    ...overrides,
  };
  return { db, runs, state };
}

export const quietLog = { info: () => {}, warn: () => {}, error: () => {} };

export function workspace() {
  const root = mkdtempSync(path.join(tmpdir(), 'surface-backup-'));
  const dir = path.join(root, 'backups');
  const uploads = path.join(root, 'uploads');
  mkdirSync(dir);
  mkdirSync(uploads);
  return { root, dir, uploads };
}

export function writeUpload(uploads: string, content: string): string {
  const key = blobKey(Buffer.from(content));
  const file = path.join(uploads, ...key.split('/'));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
  return key;
}

export function deps(
  at: { dir: string; uploads: string },
  overrides: Partial<CreateBackupDeps> = {},
): CreateBackupDeps {
  return {
    db: fakeDb().db,
    tools: fakeTools(),
    dir: at.dir,
    uploads: at.uploads,
    version: '1.2.3',
    retention: 14,
    log: quietLog,
    now: () => new Date('2026-12-30T02:00:00Z'),
    freeBytes: () => Promise.resolve(10 * 1024 ** 3),
    ...overrides,
  };
}
