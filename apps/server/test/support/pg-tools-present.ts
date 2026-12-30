/**
 * Whether `pg_dump`, `pg_restore` and `psql` can be run, for the tests that need them. A machine
 * without them skips those tests and says so; CI must have them, so there it is a failure.
 */
import { spawnSync } from 'node:child_process';

export const PG_TOOLS = ['pg_dump', 'pg_restore', 'psql'] as const;

export function pgToolsPresent(
  { PATH, CI }: { PATH?: string | undefined; CI?: string | undefined },
  warn: (message: string) => void = (message) => process.stderr.write(`${message}\n`),
): boolean {
  const missing = PG_TOOLS.filter(
    (tool) => spawnSync(tool, ['--version'], { env: { PATH: PATH ?? '' } }).status !== 0,
  );
  if (missing.length === 0) return true;
  const what = `${missing.join(', ')} not found on PATH. Install the PostgreSQL 17 client tools.`;
  if (CI && CI !== 'false') throw new Error(`${what} CI must not skip these tests.`);
  warn(`SKIPPED, backup and restore on Postgres: ${what}`);
  return false;
}
