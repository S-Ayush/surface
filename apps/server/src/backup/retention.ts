/** Which backups go (SPEC-072 §4.4 step 8, AC-2, E-11, E-12). */
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { readManifest } from './manifest-file.js';
import { listBackups, parseBackupName } from './store.js';

export interface Candidate {
  readonly name: string;
  /** From the manifest; `undefined` when it can't be read. */
  readonly workspaceId: string | null | undefined;
  /** Every file the database listed is in it. */
  readonly complete: boolean;
}

/**
 * Of the automatic files of `current`'s workspace, keeps the newest `retention` by the time in
 * their names and the newest complete one, and returns the rest. So a file that is gone for good
 * can't fill the disk, and incomplete backups can't push out the last whole one. Never chosen:
 * another workspace's file (a database set up again), one with an unreadable manifest, a manual
 * one, any other name, and `current`, which counts even if the clock jumped back. A file dated
 * after `current` holds no slot, so a clock that once ran ahead can't keep the real backups out.
 */
export function expiredBackups(
  files: readonly Candidate[],
  retention: number,
  current: string,
): string[] {
  const made = files.find((file) => file.name === current);
  const now = parseBackupName(current)?.stamp;
  if (!made?.workspaceId || !now) return [];
  const others = files
    .flatMap((file) => {
      const parsed = parseBackupName(file.name);
      return parsed?.kind === 'auto' &&
        file.name !== current &&
        file.workspaceId === made.workspaceId &&
        parsed.stamp <= now
        ? [{ ...file, stamp: parsed.stamp }]
        : [];
    })
    .sort((a, b) => b.stamp.localeCompare(a.stamp) || b.name.localeCompare(a.name));
  const complete = [made, ...others].find((file) => file.complete)?.name;
  return others
    .slice(Math.max(retention - 1, 0))
    .map((file) => file.name)
    .filter((name) => name !== complete);
}

export async function pruneBackups(
  dir: string,
  retention: number,
  current: string,
): Promise<string[]> {
  const files: Candidate[] = [];
  for (const { name, kind } of await listBackups(dir)) {
    if (kind !== 'auto') continue;
    const manifest = await readManifest(path.join(dir, name));
    files.push({ name, workspaceId: manifest?.workspaceId, complete: manifest?.skipped === 0 });
  }
  const expired = expiredBackups(files, retention, current);
  for (const file of expired) await rm(path.join(dir, file), { force: true });
  return expired;
}

/**
 * The automatic files pruning never deletes, whatever their age: another workspace's, and those
 * whose manifest can't be read. They only take up space, so the operator is told about them.
 * Without a `workspaceId`, only the unreadable ones can be told.
 */
export async function strandedBackups(
  dir: string,
  workspaceId: string | null | undefined,
): Promise<{ count: number; bytes: number }> {
  let count = 0;
  let bytes = 0;
  for (const file of await listBackups(dir)) {
    if (file.kind !== 'auto') continue;
    const manifest = await readManifest(path.join(dir, file.name));
    if (manifest && (!workspaceId || manifest.workspaceId === workspaceId)) continue;
    count++;
    bytes += file.bytes;
  }
  return { count, bytes };
}
