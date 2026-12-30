/** `RestoreDb` on Postgres. Its connections are named apart from a running Surface's. */
import type { Logger } from 'pino';
import { ensureExtensions } from '../db/checks.js';
import { LOCKS } from '../db/locks.js';
import { migrate, type Migration } from '../db/migrate.js';
import type { Pool } from '../db/pool.js';
import { extensionsCheck } from '../cli/doctor/checks.js';
import { extensionFacts } from '../cli/doctor/probes.js';
import type { RestoreDb } from './restore.js';
import { pgBackupDb } from './store.js';

/** `application_name` of the server, its jobs and its sync hub (SPEC-072 §4.6 step 5). */
export const SERVER_APPLICATION_NAMES = ['surface', 'surface-jobs', 'surface-sync-hub'];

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
    async target() {
      const facts = await one<{ ours: boolean; tables: boolean; workspace: boolean }>(
        `SELECT to_regclass('public.schema_migrations') IS NOT NULL AS ours,
                to_regclass('public.workspace') IS NOT NULL AS workspace,
                EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                         WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
                           AND n.nspname NOT LIKE 'pg\\_%'
                           AND n.nspname NOT IN ('information_schema', 'pgboss')
                           AND NOT EXISTS (SELECT 1 FROM pg_depend d
                                            WHERE d.classid = 'pg_class'::regclass
                                              AND d.objid = c.oid AND d.deptype = 'e')) AS tables`,
      );
      if (!facts.ours) return facts.tables ? 'foreign' : 'empty';
      if (!facts.workspace) return 'empty';
      const { used } = await one<{ used: boolean }>(
        'SELECT EXISTS (SELECT 1 FROM workspace) OR EXISTS (SELECT 1 FROM users) AS used',
      );
      return used ? 'workspace' : 'empty';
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
    fileKeys: () => backup.fileKeys(),
    counts: () =>
      one<{ people: number; issues: number }>(
        `SELECT (SELECT count(*)::int FROM users) AS people,
                (SELECT count(*)::int FROM issues) AS issues`,
      ),
  };
}
