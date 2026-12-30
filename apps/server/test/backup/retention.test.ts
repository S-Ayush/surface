// SPEC-072 §4.4 step 8: AC-2, E-2, E-11, E-12.
import { mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { expiredBackups, pruneBackups, type Candidate } from '../../src/backup/retention.js';
import { backupName, parseBackupName } from '../../src/backup/store.js';
import { tarWriter } from '../../src/backup/tar.js';
import { workspace } from './fixtures.js';

const auto = (day: number) => backupName('auto', new Date(Date.UTC(2026, 11, day, 2)), '1.0.0');
const OURS = '01930000-0000-7000-8000-000000000001';
const whole = (name: string): Candidate => ({ name, workspaceId: OURS, complete: true });
const holed = (name: string): Candidate => ({ name, workspaceId: OURS, complete: false });

/** A file whose manifest reads as a complete backup of our workspace. */
async function writeBackup(file: string) {
  const handle = await open(file, 'w');
  const tar = tarWriter(handle);
  const manifest = Buffer.from(
    JSON.stringify({
      format: 1,
      createdAt: '2026-12-01T02:00:00.000Z',
      version: '1.0.0',
      migrations: [],
      postgres: 17,
      databaseBytes: 1,
      syncPosition: 0,
      workspaceId: OURS,
      skipped: 0,
      skippedKeys: [],
      dump: { sha256: '0'.repeat(64), bytes: 0 },
      uploads: { count: 0, bytes: 0 },
    }),
  );
  await tar.add('manifest.json', manifest.length, Readable.from([manifest]));
  await tar.finish();
  await handle.close();
}

describe('retention', () => {
  it('keeps the newest N automatic files and deletes the rest', () => {
    expect(expiredBackups([auto(1), auto(3), auto(2), auto(4)].map(whole), 2, auto(4))).toEqual([
      auto(2),
      auto(1),
    ]);
  });

  it('keeps the new file when the clock jumped back, and deletes nothing named later', () => {
    expect(expiredBackups([auto(1), auto(8), auto(9)].map(whole), 2, auto(1))).toEqual([]);
  });

  it('gives no slot to a file named in the future', () => {
    expect(expiredBackups([auto(1), auto(2), auto(3), auto(30)].map(whole), 2, auto(3))).toEqual([
      auto(1),
    ]);
  });

  it('keeps the newest complete one beyond the newest N', () => {
    const files = [whole(auto(1)), whole(auto(2)), holed(auto(3)), holed(auto(4))];
    expect(expiredBackups(files, 2, auto(4))).toEqual([auto(1)]);
  });

  it('never chooses a manual file, another name, a link or a folder', async () => {
    const { dir } = workspace();
    const manual = backupName('manual', new Date(Date.UTC(2020, 0, 1)), '1.0.0');
    for (const name of [auto(1), auto(2), manual, 'notes.txt', `${auto(3)}.partial`]) {
      writeFileSync(path.join(dir, name), 'x');
    }
    await writeBackup(path.join(dir, auto(1)));
    await writeBackup(path.join(dir, auto(2)));
    mkdirSync(path.join(dir, auto(4)));
    symlinkSync(path.join(dir, 'notes.txt'), path.join(dir, auto(5)));
    expect(await pruneBackups(dir, 1, auto(2))).toEqual([auto(1)]);
    expect(readdirSync(dir).sort()).toEqual(
      [auto(2), auto(4), auto(5), manual, 'notes.txt', `${auto(3)}.partial`].sort(),
    );
  });

  it('only ever chooses older-ranked automatic backups, for any file names', () => {
    const name = fc.oneof(
      fc.string(),
      fc
        .tuple(
          fc.constantFrom('auto' as const, 'manual' as const),
          fc.integer({ min: 0, max: 4e9 }),
        )
        .map(([kind, seconds]) => backupName(kind, new Date(seconds * 1000), '1.0.0')),
    );
    fc.assert(
      fc.property(
        fc.uniqueArray(name, { maxLength: 30 }),
        fc.integer({ min: 1, max: 10 }),
        (files, retention) => {
          const current = auto(15);
          const all = [...new Set([...files, current])];
          const gone = expiredBackups(all.map(whole), retention, current);
          // Files named later than the new one are left alone and counted for nothing.
          const autos = all.filter((f) => {
            const parsed = parseBackupName(f);
            return parsed?.kind === 'auto' && parsed.stamp <= parseBackupName(current)!.stamp;
          });
          expect(gone).not.toContain(current);
          expect(gone.every((f) => autos.includes(f))).toBe(true);
          expect(autos.length - gone.length).toBe(Math.min(autos.length, retention));
          const kept = autos.filter((f) => !gone.includes(f) && f !== current);
          for (const old of gone) {
            for (const newer of kept) {
              expect(parseBackupName(old)!.stamp <= parseBackupName(newer)!.stamp).toBe(true);
            }
          }
        },
      ),
      propertyParameters({ seed: 72, numRuns: 300 }),
    );
  });
});
