// The review's data-loss cases: B1 (a delete while the dump runs) and B3 (a backup without its
// files, or of a database without a workspace, must not push the good ones out). Over the real
// `pgBackupDb`.
import { readdirSync, rmSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createBackup } from '../../src/backup/create.js';
import { pgBackupDb } from '../../src/backup/store.js';
import { readTarIndex } from '../../src/backup/tar.js';
import { fakePg } from './fake-pg.js';
import { deps, fakeTools, workspace, writeUpload } from './fixtures.js';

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

describe('a hollow backup (B3)', () => {
  it('prunes nothing when a file the database lists is not on the volume', async () => {
    const at = workspace();
    const key = writeUpload(at.uploads, 'the only copy is in the old backup');
    rmSync(path.join(at.uploads, 'sha256'), { recursive: true });
    writeFileSync(path.join(at.dir, OLD), 'the good one');
    const pg = fakePg({ files: [key] });
    const result = await createBackup(deps(at, { db: pgBackupDb(pg.pool), retention: 1 }), 'auto');
    expect(result.skipped).toBe(1);
    expect(readdirSync(at.dir)).toContain(OLD);
  });

  it('prunes nothing when the database has no workspace', async () => {
    const at = workspace();
    writeFileSync(path.join(at.dir, OLD), 'the good one');
    const pg = fakePg({ workspace: false });
    await createBackup(deps(at, { db: pgBackupDb(pg.pool), retention: 1 }), 'auto');
    expect(readdirSync(at.dir)).toContain(OLD);
  });
});
