/**
 * Postgres compatibility checks run before migrations (SPEC-004 §8 step 4, E8).
 */
import type { Logger } from 'pino';
import { StartupError } from '../startup-error.js';
import type { Queryable } from './pool.js';

export const MIN_POSTGRES_MAJOR = 17;
export const REQUIRED_EXTENSIONS = ['pg_trgm'] as const;
/** `contains` filters lowercase with the ICU root collation (SPEC-003 §7.4). */
export const REQUIRED_COLLATIONS = ['und-x-icu'] as const;

/** Throws unless `server_version_num` is at least the supported major version. */
export function assertSupportedVersion(versionNum: number, versionText: string): void {
  if (!Number.isInteger(versionNum) || versionNum < MIN_POSTGRES_MAJOR * 10_000) {
    throw new StartupError(
      `Surface needs PostgreSQL ${MIN_POSTGRES_MAJOR} or newer, but the database is running ${versionText}. Upgrade PostgreSQL (the bundled compose file uses postgres:${MIN_POSTGRES_MAJOR}).`,
    );
  }
}

export async function checkPostgresVersion(db: Queryable): Promise<string> {
  const { rows } = await db.query<{ num: string; text: string }>(
    "SELECT current_setting('server_version_num') AS num, current_setting('server_version') AS text",
  );
  const row = rows[0];
  if (!row) throw new StartupError('Could not read the PostgreSQL server version.');
  assertSupportedVersion(Number(row.num), row.text);
  return row.text;
}

/**
 * Throws unless each required collation exists. Postgres builds with ICU (the official images
 * do) create them; a server built without ICU can't run text filters.
 */
export async function checkCollations(
  db: Queryable,
  collations: readonly string[] = REQUIRED_COLLATIONS,
): Promise<void> {
  for (const name of collations) {
    const { rowCount } = await db.query('SELECT 1 FROM pg_collation WHERE collname = $1', [name]);
    if (rowCount) continue;
    throw new StartupError(
      `The PostgreSQL collation "${name}" is missing, so this server was built without ICU support. Use a PostgreSQL build with ICU, such as the official postgres:${MIN_POSTGRES_MAJOR} image.`,
    );
  }
}

/** Postgres's `normalize()` (SPEC-023 §4.2, D34) fails unless the database encoding is UTF8. */
export const REQUIRED_ENCODING = 'UTF8';

/**
 * Throws unless the database encoding is UTF8. Runs before any migration: with empty tables the
 * search migration would succeed on another encoding and later writes would fail.
 */
export async function checkServerEncoding(db: Queryable): Promise<void> {
  const { rows } = await db.query<{ encoding: string }>(
    "SELECT current_setting('server_encoding') AS encoding",
  );
  const encoding = rows[0]?.encoding;
  if (encoding === REQUIRED_ENCODING) return;
  throw new StartupError(
    `The PostgreSQL database uses the ${encoding ?? 'unknown'} encoding, but Surface needs ${REQUIRED_ENCODING} for search. Create the database with ENCODING 'UTF8' (the bundled postgres:${MIN_POSTGRES_MAJOR} image does), then restore your data into it with pg_dump and pg_restore.`,
  );
}

/**
 * Make sure each required extension is installed, creating it when the database
 * user is allowed to. Otherwise exit with the exact SQL an administrator must run.
 */
export async function ensureExtensions(
  db: Queryable,
  log: Logger,
  extensions: readonly string[] = REQUIRED_EXTENSIONS,
): Promise<void> {
  for (const name of extensions) {
    const installed = await db.query('SELECT 1 FROM pg_extension WHERE extname = $1', [name]);
    if (installed.rowCount) continue;

    const available = await db.query('SELECT 1 FROM pg_available_extensions WHERE name = $1', [
      name,
    ]);
    if (!available.rowCount) {
      throw new StartupError(
        `The PostgreSQL extension ${name} is not available on this server. Install the PostgreSQL contrib package, or enable ${name} in your database provider's settings.`,
      );
    }

    try {
      // `name` comes from the fixed list above, never from user input.
      await db.query(`CREATE EXTENSION IF NOT EXISTS ${quoteIdent(name)}`);
      log.info({ extension: name }, 'created PostgreSQL extension');
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      // Another process created it between our check and CREATE (startup runs this
      // under the migrations lock, but other tools may not): installed is installed.
      if (code === '23505' || code === '42710') {
        const recheck = await db.query('SELECT 1 FROM pg_extension WHERE extname = $1', [name]);
        if (recheck.rowCount) continue;
      }
      if (code === '42501') {
        const { rows } = await db.query<{ db: string }>('SELECT current_database() AS db');
        throw new StartupError(
          `The PostgreSQL extension ${name} is not installed and the database user is not allowed to create it. Ask a database administrator to run this in database "${rows[0]?.db ?? '?'}": CREATE EXTENSION ${name};`,
          { cause: error },
        );
      }
      throw error;
    }
  }
}

function quoteIdent(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}
