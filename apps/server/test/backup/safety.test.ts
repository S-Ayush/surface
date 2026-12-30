// The review's data-loss cases: B1 (a delete while the dump runs) and B3 (a backup without its
// files, or of a database without a workspace, must not push the good ones out). Over the real
// `pgBackupDb`.
import { readdirSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createBackup } from '../../src/backup/create.js';
import { strandedBackups } from '../../src/backup/retention.js';
import { readManifest } from '../../src/backup/manifest-file.js';
import { pgBackupDb } from '../../src/backup/store.js';
import { readTarIndex } from '../../src/backup/tar.js';
import { fakePg, WORKSPACE } from './fake-pg.js';
import { deps, fakeTools, quietLog, workspace, writeUpload } from './fixtures.js';

const OLD = 'surface-auto-20261229T020000Z-v1.2.3.tar';

async function entryNames(file: string) {
  const handle = await open(file, 'r');
  try {
    return (await readTarIndex(handle)).map((entry) => entry.name);
  } finally {
    await handle.close();
  }
}

describe('what the dump refers to (B1)', () => {
  it('holds every file of the dump’s own snapshot, deleted before or added after it', async () => {
    const at = workspace();
    const deletedBefore = writeUpload(at.uploads, 'deleted before the snapshot');
    const purged = writeUpload(at.uploads, 'purged while the dump runs');
    const added = writeUpload(at.uploads, 'added while the dump runs');
    const pg = fakePg({ files: [purged] });
    const dumping = fakeTools();
    const tools = fakeTools({
      dump: async (fd, ...rest) => {
        await dumping.dump(fd, ...rest);
        pg.live.files = [added];
      },
    });
    const result = await createBackup(deps(at, { db: pgBackupDb(pg.pool), tools }), 'manual');
    const names = await entryNames(result.path);
    expect(names).toContain(`uploads/${purged}`);
    expect(names).not.toContain(`uploads/${deletedBefore}`);
    expect(names).not.toContain(`uploads/${added}`);
    expect(result.skipped).toBe(0);
  });
});

/** A real backup file, made over `state` at 02:00 on `day` of December. */
async function backupAt(
  at: ReturnType<typeof workspace>,
  day: number,
  state: Parameters<typeof fakePg>[0],
  retention = 14,
) {
  const pg = fakePg(state);
  const now = () => new Date(Date.UTC(2026, 11, day, 2));
  const made = deps(at, { db: pgBackupDb(pg.pool), retention, now });
  return (await createBackup(made, 'auto')).fileName;
}

const OTHER = '01930000-0000-7000-8000-000000000002';

describe('which backups are pruned (B3, §4.4 step 8)', () => {
  it('keeps the newest N and the newest complete one', async () => {
    const at = workspace();
    const lost = `sha256/aa/bb/aabb${'0'.repeat(60)}`;
    const older = await backupAt(at, 1, {});
    const complete = await backupAt(at, 2, {});
    const first = await backupAt(at, 3, { files: [lost] }, 2);
    expect(readdirSync(at.dir).sort()).toEqual([complete, first]);
    const second = await backupAt(at, 4, { files: [lost] }, 2);
    // One file gone for good must not fill the disk.
    const third = await backupAt(at, 5, { files: [lost] }, 2);
    expect(readdirSync(at.dir).sort()).toEqual([complete, second, third]);
    expect(older).not.toBe(complete);
  });

  it('never touches another workspace’s backups, or one it cannot read', async () => {
    const at = workspace();
    const theirs = await backupAt(at, 1, { workspace: OTHER });
    writeFileSync(path.join(at.dir, OLD), 'no manifest to read');
    await backupAt(at, 30, {}, 1);
    const newest = await backupAt(at, 31, {}, 1);
    expect(readdirSync(at.dir).sort()).toEqual([theirs, OLD, newest].sort());
  });

  it('prunes nothing when the database has no workspace', async () => {
    const at = workspace();
    const good = await backupAt(at, 1, {});
    await backupAt(at, 2, { workspace: undefined }, 1);
    expect(readdirSync(at.dir)).toContain(good);
  });
});

describe('what a backup left out', () => {
  it('is counted in the manifest and logged by storage key', async () => {
    const at = workspace();
    const lost = `sha256/aa/bb/aabb${'0'.repeat(60)}`;
    const warn = vi.fn();
    const pg = fakePg({ files: [lost] });
    const log = { ...quietLog, warn };
    const result = await createBackup(deps(at, { db: pgBackupDb(pg.pool), log }), 'manual');
    expect(await readManifest(result.path)).toMatchObject({
      workspaceId: WORKSPACE,
      skipped: 1,
      skippedKeys: [lost],
    });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ storageKeys: [lost] }),
      expect.any(String),
    );
  });
});

describe('the dump’s transaction', () => {
  it('is not ended by the server’s transaction_timeout', async () => {
    const at = workspace();
    const pg = fakePg();
    await createBackup(deps(at, { db: pgBackupDb(pg.pool) }), 'manual');
    expect(pg.queries.some((q) => /'transaction_timeout'/.test(q))).toBe(true);
  });
});

describe('backups that pruning never touches', () => {
  it('are counted: another workspace’s, and those it cannot read', async () => {
    const at = workspace();
    await backupAt(at, 1, { workspace: OTHER });
    writeFileSync(path.join(at.dir, OLD), 'no manifest to read');
    await backupAt(at, 3, {});
    expect(await strandedBackups(at.dir, WORKSPACE)).toMatchObject({ count: 2 });
    // Without knowing the workspace, only the unreadable one can be told.
    expect(await strandedBackups(at.dir, null)).toEqual({ count: 1, bytes: 19 });
  });

  it('are named when there is no space', async () => {
    const at = workspace();
    writeFileSync(path.join(at.dir, OLD), 'no manifest to read');
    const pg = fakePg();
    const full = deps(at, { db: pgBackupDb(pg.pool), freeBytes: () => Promise.resolve(1) });
    await expect(createBackup(full, 'auto')).rejects.toThrow(
      /1 automatic backup \(19 B\) .* never deleted/,
    );
  });
});
