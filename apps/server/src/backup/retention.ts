/** Which backups go (SPEC-072 §4.4 step 8, AC-2, E-11, E-12). */
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { listBackups, parseBackupName } from './store.js';

/**
 * The automatic files beyond the newest `retention`, by the time in their names. `current`, the
 * file just made, always stays and counts as one of them, even if the clock jumped back. A file
 * dated after it holds no slot and is left alone, so a clock that once ran ahead can't keep the
 * real backups out. Manual files and any other name are never chosen.
 */
export function expiredBackups(
  files: readonly string[],
  retention: number,
  current: string,
): string[] {
  const now = parseBackupName(current)?.stamp ?? '';
  const others = files
    .flatMap((file) => {
      const parsed = parseBackupName(file);
      return parsed?.kind === 'auto' && file !== current && parsed.stamp <= now ? [parsed] : [];
    })
    .sort((a, b) => b.stamp.localeCompare(a.stamp) || b.name.localeCompare(a.name));
  return others.slice(Math.max(retention - 1, 0)).map((file) => file.name);
}

export async function pruneBackups(
  dir: string,
  retention: number,
  current: string,
): Promise<string[]> {
  const files = (await listBackups(dir)).map((file) => file.name);
  const expired = expiredBackups(files, retention, current);
  for (const file of expired) await rm(path.join(dir, file), { force: true });
  return expired;
}
