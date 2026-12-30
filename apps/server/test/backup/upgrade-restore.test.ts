// SPEC-072 §4.6 step 6, §3 flow 4: after an upgrade that failed half way, the old version must
// still restore over the database. `migrate()` runs for real, over a pretend catalog.
import type { PoolClient } from 'pg';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { pgRestoreDb } from '../../src/backup/restore-db.js';
import { migrate, type Migration } from '../../src/db/migrate.js';
import type { Pool } from '../../src/db/pool.js';

const log = pino({ level: 'silent' });

interface Object_ {
  schema: string;
  name: string;
  kind: string;
}

interface State {
  objects: Object_[];
  history: { idx: number; tag: string; hash: string; applied_by_version: string }[];
  relations?: unknown;
}

const KINDS: [RegExp, string][] = [
  [/^CREATE TABLE (?:IF NOT EXISTS )?(\w+)/, 'table'],
  [/^CREATE VIEW (\w+)/, 'view'],
  [/^CREATE MATERIALIZED VIEW (\w+)/, 'materialized view'],
  [/^CREATE SEQUENCE (\w+)/, 'sequence'],
  [/^CREATE FUNCTION (\w+)/, 'function'],
  [/^CREATE TYPE (\w+)/, 'type'],
];

/** Enough of Postgres for `migrate` and `target`: transactions, `CREATE` and the catalog. */
function fakeCatalog() {
  let committed: State = { objects: [], history: [] };
  let open: State | undefined;
  const state = () => open ?? committed;
  const add = (name: string, kind: string) => {
    if (state().objects.some((o) => o.name === name)) return;
    state().objects.push({ schema: 'public', name, kind });
  };
  const query = (text: string, values: unknown[] = []) => {
    const sql = text.trim();
    let rows: object[] = [];
    const created = KINDS.flatMap(([pattern, kind]) => {
      const name = pattern.exec(sql)?.[1];
      return name ? [{ name, kind }] : [];
    })[0];
    if (sql === 'BEGIN') open = structuredClone(committed);
    else if (sql === 'COMMIT') [committed, open] = [state(), undefined];
    else if (sql === 'ROLLBACK') open = undefined;
    else if (created) add(created.name, created.kind);
    else if (sql === 'BOOM') return Promise.reject(new Error('the migration is broken'));
    else if (sql.includes('pg_try_advisory_lock')) rows = [{ locked: true }];
    else if (sql.startsWith('SELECT idx, tag')) rows = state().history;
    else if (sql.startsWith('INSERT INTO schema_migrations')) {
      const [idx, tag, hash, by] = values as [number, string, string, string];
      state().history.push({ idx, tag, hash, applied_by_version: by });
    } else if (sql.includes('to_regclass')) {
      rows = [{ found: state().objects.some((o) => o.name === 'system_status') }];
    } else if (sql.startsWith('INSERT INTO system_status')) {
      state().relations = JSON.parse(String(values[0]));
    } else if (sql.includes("key = 'relations'")) {
      rows = state().relations ? [{ value: state().relations }] : [];
    } else if (sql.includes('information_schema.columns')) {
      rows = ['idx', 'tag', 'hash', 'applied_at', 'applied_by_version'].map((name) => ({ name }));
    } else if (sql.startsWith('SELECT tag FROM')) rows = state().history;
    else if (sql.includes('AS kind')) rows = state().objects;
    else if (sql.includes('AS used')) rows = [{ used: true }];
    return Promise.resolve({ rows });
  };
  const client = { query, release: () => {} };
  const pool = {
    query,
    connect: () => Promise.resolve(client as unknown as PoolClient),
  } as unknown as Pool;
  return { pool, add };
}

const migration = (idx: number, tag: string, ...statements: string[]): Migration => ({
  idx,
  tag,
  hash: tag,
  statements,
});

const OLD = migration(
  0,
  '0000_old',
  'CREATE TABLE workspace ()',
  'CREATE TABLE users ()',
  'CREATE TABLE system_status ()',
);
const NEXT = migration(
  1,
  '0001_next',
  'CREATE TABLE next_table ()',
  'CREATE VIEW next_view AS SELECT 1',
  'CREATE MATERIALIZED VIEW next_totals AS SELECT 1',
  'CREATE SEQUENCE next_numbers',
  'CREATE FUNCTION next_touch() RETURNS trigger',
  "CREATE TYPE next_state AS ENUM ('a')",
);
const BROKEN = migration(2, '0002_broken', 'CREATE TABLE never_made ()', 'BOOM');

async function failedUpgrade(before: (catalog: ReturnType<typeof fakeCatalog>) => void) {
  const catalog = fakeCatalog();
  await migrate(catalog.pool, { log, appVersion: '1.0.0', migrations: [OLD] });
  before(catalog);
  await expect(
    migrate(catalog.pool, { log, appVersion: '1.1.0', migrations: [OLD, NEXT, BROKEN] }),
  ).rejects.toThrow('0002_broken');
  const old = pgRestoreDb(catalog.pool, { log, appVersion: '1.0.0', migrations: [OLD] });
  return old.target();
}

describe('restoring with the old version after a failed upgrade', () => {
  it('replaces everything the migrations that did commit have made', async () => {
    expect(await failedUpgrade(() => {})).toBe('workspace');
  });

  it('still refuses what no migration made', async () => {
    const target = await failedUpgrade((catalog) => catalog.add('orders', 'table'));
    expect(target).toEqual({ foreign: ['public.orders'] });
  });
});
