// SPEC-072 AC-5, AC-7, AC-9 against a real Postgres. Needs `pg_dump`, `pg_restore` and `psql`
// 17 on PATH: without them it is skipped, except in CI.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBackup } from '../../src/backup/create.js';
import { backupDeps } from '../../src/backup/deps.js';
import { pgTools } from '../../src/backup/pg-tools.js';
import { pgRestoreDb } from '../../src/backup/restore-db.js';
import { restoreBackup, type RestoreDeps } from '../../src/backup/restore.js';
import { ensureExtensions } from '../../src/db/checks.js';
import { loadMigrations, migrate } from '../../src/db/migrate.js';
import { createPool } from '../../src/db/pool.js';
import { uploadsDir } from '../../src/data-dir.js';
import { localBlobStore } from '../../src/files/blob-store.js';
import { createTestDatabase, silentLog, type TestDatabase } from '../db.js';
import { testConfig } from '../helpers.js';
import { seedFixture } from '../seed.js';
import { pgToolsPresent } from '../support/pg-tools-present.js';
import { quietLog } from './fixtures.js';

const migrations = loadMigrations();
// The test config's own PATH may not have the tools.
const toolPath = process.env.PATH ?? testConfig().toolPath;

const withTools = pgToolsPresent({ PATH: toolPath, CI: process.env.CI });

describe.skipIf(!withTools)('backup and restore on Postgres', () => {
  const made: TestDatabase[] = [];
  const dataDir = mkdtempSync(path.join(tmpdir(), 'surface-restore-int-'));
  let file = '';

  async function database(options?: { migrated: boolean }) {
    const db = await createTestDatabase(options);
    made.push(db);
    return db;
  }

  function restoreDeps(url: string) {
    const pool = createPool(url, silentLog, { max: 4, applicationName: 'surface-cli-restore' });
    const deps: RestoreDeps = {
      db: pgRestoreDb(pool, { log: silentLog, appVersion: '1.2.3', migrations }),
      tools: pgTools({ databaseUrl: url, toolPath }),
      blobs: localBlobStore(uploadsDir(dataDir)),
      dir: path.join(dataDir, 'backups'),
      uploads: uploadsDir(dataDir),
      version: '0.0.0',
      migrations: migrations.map((m) => m.tag),
      log: quietLog,
    };
    return { pool, deps };
  }

  const position = async (pool: ReturnType<typeof createPool>) =>
    Number(
      (await pool.query<{ v: string }>('SELECT last_sync_id::text AS v FROM sync_state')).rows[0]
        ?.v,
    );

  beforeAll(async () => {
    const source = await database();
    const { url } = source;
    const pool = createPool(url, silentLog, { max: 3 });
    await pool.query('INSERT INTO debug_items (id, title, sync_groups) VALUES ($1, $2, $3)', [
      '00000000-0000-7000-8000-000000000001',
      'kept',
      ['workspace'],
    ]);
    const config = testConfig({ databaseUrl: url, dataDir, toolPath });
    file = (await createBackup(backupDeps(config, pool, quietLog), 'manual')).path;
    await pool.end();
  });

  afterAll(async () => {
    for (const db of made) await db.drop();
  });

  it('gives back every row on an empty server, past every sync position (AC-5, AC-8)', async () => {
    const target = await database({ migrated: false });
    const { pool, deps } = restoreDeps(target.url);
    await restoreBackup(deps, file);
    const { rows } = await pool.query('SELECT title FROM debug_items');
    expect(rows).toEqual([{ title: 'kept' }]);
    expect(await position(pool)).toBeGreaterThanOrEqual(1_000_000);
    await pool.end();
  });

  it('takes a database with a workspace only with --replace, and then whole (AC-6)', async () => {
    const target = await database();
    await seedFixture(target);
    const { pool, deps } = restoreDeps(target.url);
    await pool.query('INSERT INTO debug_items (id, title, sync_groups) VALUES ($1, $2, $3)', [
      '00000000-0000-7000-8000-000000000003',
      'goes',
      ['workspace'],
    ]);
    await expect(restoreBackup(deps, file)).rejects.toThrow('--replace');
    expect((await pool.query('SELECT title FROM debug_items')).rows).toEqual([{ title: 'goes' }]);
    await restoreBackup(deps, file, { replace: true });
    expect((await pool.query('SELECT title FROM debug_items')).rows).toEqual([{ title: 'kept' }]);
    expect((await pool.query('SELECT 1 FROM users')).rows).toEqual([]);
    await pool.end();
  });

  it('leaves the old database whole when the load fails (AC-7)', async () => {
    const target = await database();
    const { pool, deps } = restoreDeps(target.url);
    // The epilogue fails after everything was dropped and loaded, inside the transaction.
    await pool.query("INSERT INTO debug_items (id, title, sync_groups) VALUES ($1, 'old', $2)", [
      '00000000-0000-7000-8000-000000000002',
      ['workspace'],
    ]);
    const broken: RestoreDeps = {
      ...deps,
      tools: {
        ...deps.tools,
        load: (dump, prologue) => deps.tools.load(dump, prologue, 'SELECT 1 / 0;'),
      },
    };
    await expect(restoreBackup(broken, file, { replace: true })).rejects.toMatchObject({
      exitCode: 1,
    });
    expect((await pool.query('SELECT title FROM debug_items')).rows).toEqual([{ title: 'old' }]);
    await pool.end();
  });

  it('restores over an upgrade that failed half way, whatever it had made (§3 flow 4)', async () => {
    const target = await database();
    const { pool, deps } = restoreDeps(target.url);
    await seedFixture(target);
    const next = (tag: string, ...statements: string[]) => ({
      idx: migrations.length + (tag === 'broken' ? 1 : 0),
      tag,
      hash: tag,
      statements,
    });
    const upgrade = migrate(pool, {
      log: silentLog,
      appVersion: '9.0.0',
      migrations: [
        ...migrations,
        next(
          'next',
          "CREATE TYPE next_state AS ENUM ('a')",
          'CREATE TABLE next_table (state next_state)',
          'CREATE VIEW next_view AS SELECT * FROM next_table',
          'CREATE SEQUENCE next_numbers',
          'CREATE FUNCTION next_one() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$',
        ),
        next('broken', 'SELECT 1 / 0'),
      ],
    });
    await expect(upgrade).rejects.toThrow('broken');
    await restoreBackup(deps, file, { replace: true });
    const { rows } = await pool.query(
      `SELECT to_regclass('next_view') AS view, to_regtype('next_state') AS type,
              to_regprocedure('next_one()') AS function`,
    );
    expect(rows).toEqual([{ view: null, type: null, function: null }]);
    await pool.end();
  });

  it('migrates a backup made before the newest migration (AC-9)', async () => {
    const older = await database({ migrated: false });
    const olderPool = createPool(older.url, silentLog, { max: 3 });
    await migrate(olderPool, {
      log: silentLog,
      appVersion: '0.0.0',
      migrations: migrations.slice(0, -1),
      beforeMigrate: (client) => ensureExtensions(client, silentLog),
    });
    const config = testConfig({ databaseUrl: older.url, dataDir, toolPath });
    const earlier = await createBackup(backupDeps(config, olderPool, quietLog), 'manual');
    await olderPool.end();

    const target = await database({ migrated: false });
    const { pool, deps } = restoreDeps(target.url);
    await restoreBackup(deps, earlier.path);
    const { rows } = await pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM schema_migrations',
    );
    expect(rows[0]?.n).toBe(migrations.length);
    await pool.end();
  });
});
