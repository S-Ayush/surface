/** `RestoreDb` on Postgres. Its connections are named apart from a running Surface's. */
import type { Logger } from 'pino';
import { ensureExtensions } from '../db/checks.js';
import { LOCKS } from '../db/locks.js';
import { migrate, type Migration } from '../db/migrate.js';
import { surfaceRelations } from '../db/relations.js';
import type { Pool } from '../db/pool.js';
import { extensionsCheck } from '../cli/doctor/checks.js';
import { extensionFacts } from '../cli/doctor/probes.js';
import type { RestoreDb, Target } from './restore.js';
import { fileKeys, pgBackupDb, syncPosition } from './store.js';

/** `application_name` of the server, its jobs and its sync hub (SPEC-072 §4.6 step 5). */
export const SERVER_APPLICATION_NAMES = ['surface', 'surface-jobs', 'surface-sync-hub'];

/** The columns of Surface's own migration history (`db/migrate.ts`). */
const HISTORY_COLUMNS = ['applied_at', 'applied_by_version', 'hash', 'idx', 'tag'];

/**
 * Everything a program has made outside the system schemas: relations (a column's own sequence
 * goes with its table), and routines and types in `public`. Extensions' objects aren't ours to
 * judge.
 */
const OBJECTS_SQL = `
  SELECT n.nspname AS schema, c.relname AS name,
         CASE c.relkind WHEN 'S' THEN 'sequence' ELSE 'table' END AS kind
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
     AND n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'
     AND NOT EXISTS (SELECT 1 FROM pg_depend d
                      WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid
                        AND (d.deptype = 'e' OR (c.relkind = 'S' AND d.deptype IN ('a', 'i'))))
  UNION ALL
  SELECT 'public', p.proname, 'function' FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace
     AND NOT EXISTS (SELECT 1 FROM pg_depend d
                      WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
  UNION ALL
  SELECT 'public', t.typname, 'type' FROM pg_type t
   WHERE t.typnamespace = 'public'::regnamespace AND t.typtype IN ('e', 'd')
     AND NOT EXISTS (SELECT 1 FROM pg_depend d
                      WHERE d.classid = 'pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e')`;

interface CatalogObject {
  schema: string;
  name: string;
  kind: string;
}

/**
 * Surface's database is one whose migration history has Surface's columns and its first
 * migration. In it, `public` may hold only Surface's tables; in any other, there must be nothing
 * at all (SPEC-072 §4.6 step 6).
 */
async function targetOf(pool: Pool, migrations: Migration[]): Promise<Target> {
  const query = async <R extends object>(text: string) => (await pool.query<R>(text)).rows;
  const columns = await query<{ name: string }>(
    `SELECT column_name AS name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'schema_migrations'`,
  );
  const history =
    columns
      .map((c) => c.name)
      .sort()
      .join() === HISTORY_COLUMNS.join();
  const tags = history
    ? (await query<{ tag: string }>('SELECT tag FROM public.schema_migrations')).map((r) => r.tag)
    : [];
  const ours = tags.includes(migrations[0]?.tag ?? '');
  const objects = await query<CatalogObject>(OBJECTS_SQL);
  const label = (o: CatalogObject) => `${o.schema}.${o.name}`;

  if (!ours) {
    // An empty history of our own is what a first start that failed leaves behind.
    const theirs = objects.filter(
      (o) => !(history && tags.length === 0 && label(o) === 'public.schema_migrations'),
    );
    return theirs.length === 0 ? 'empty' : { foreign: theirs.map(label).sort() };
  }

  const has = (name: string) => objects.some((o) => label(o) === `public.${name}`);
  const known = surfaceRelations(migrations);
  if (has('system_status')) {
    const [row] = await query<{ value: unknown }>(
      "SELECT value FROM public.system_status WHERE key = 'relations'",
    );
    if (Array.isArray(row?.value)) for (const name of row.value) known.add(String(name));
  }
  const unknown = objects.filter(
    (o) => o.schema === 'public' && !(o.kind === 'table' && known.has(o.name)),
  );
  if (unknown.length > 0) return { foreign: unknown.map(label).sort() };
  if (!has('workspace') || !has('users')) return 'empty';
  const [row] = await query<{ used: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM workspace) OR EXISTS (SELECT 1 FROM users) AS used',
  );
  return row?.used ? 'workspace' : 'empty';
}

export function pgRestoreDb(
  pool: Pool,
  { log, appVersion, migrations }: { log: Logger; appVersion: string; migrations: Migration[] },
): RestoreDb {
  const backup = pgBackupDb(pool);
  const one = async <R extends object>(text: string, values: unknown[] = []): Promise<R> => {
    const { rows } = await pool.query<R>(text, values);
    const row = rows[0];
    if (!row) throw new Error('the database did not answer');
    return row;
  };
  return {
    lock: () => backup.lock(),
    async holdMigrations() {
      const client = await pool.connect();
      client.on('error', () => undefined);
      await client.query('SELECT pg_advisory_lock($1)', [LOCKS.migrations]);
      return async () => {
        await client.query('SELECT pg_advisory_unlock_all()').catch(() => undefined);
        client.release(true);
      };
    },
    async runningConnections() {
      const { count } = await one<{ count: number }>(
        `SELECT count(*)::int AS count FROM pg_stat_activity
          WHERE datname = current_database() AND application_name = ANY($1::text[])`,
        [SERVER_APPLICATION_NAMES],
      );
      return count;
    },
    target: () => targetOf(pool, migrations),
    syncPosition: () => syncPosition(pool),
    async recordRestore() {
      const { found } = await one<{ found: boolean }>(
        "SELECT to_regclass('public.system_status') IS NOT NULL AS found",
      );
      // Not there until the migration that adds it.
      if (!found) return;
      await pool.query(
        `INSERT INTO system_status (key, value) VALUES ('restore', '{}'::jsonb)
         ON CONFLICT (key) DO UPDATE SET updated_at = now()`,
      );
    },
    serverMajor: () => backup.serverMajor(),
    async extensionProblem() {
      const check = extensionsCheck(await extensionFacts(pool));
      return check.status === 'fail' ? check.message : undefined;
    },
    async migrate() {
      await migrate(pool, {
        log,
        appVersion,
        migrations,
        beforeMigrate: (client) => ensureExtensions(client, log),
      });
    },
    fileKeys: () => fileKeys(pool),
    counts: () =>
      one<{ people: number; issues: number }>(
        `SELECT (SELECT count(*)::int FROM users) AS people,
                (SELECT count(*)::int FROM issues) AS issues`,
      ),
  };
}
