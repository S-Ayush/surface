// B2, SPEC-072 §4.6 step 6: what `pgRestoreDb` calls a database, from its catalog rows.
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { pgRestoreDb } from '../../src/backup/restore-db.js';
import { loadMigrations } from '../../src/db/migrate.js';
import type { Pool } from '../../src/db/pool.js';

const migrations = loadMigrations();
const SURFACE_COLUMNS = ['idx', 'tag', 'hash', 'applied_at', 'applied_by_version'];

interface Catalog {
  /** `schema.name` of the tables. */
  tables: string[];
  /** Columns of `public.schema_migrations`, if it exists. */
  columns?: string[];
  tags?: string[];
  workspace?: boolean;
  /** `relations` recorded in `system_status` by a newer Surface. */
  recorded?: string[];
}

function target(catalog: Catalog) {
  const names = catalog.tables.map((t) => t.split('.'));
  const answer = (text: string): object[] => {
    // What the first version asked, so this test ran against it too.
    if (text.includes('AS ours')) {
      return [
        {
          ours: catalog.columns !== undefined,
          workspace: catalog.tables.includes('public.workspace'),
          tables: names.length > 0,
        },
      ];
    }
    if (text.includes('information_schema.columns')) {
      return (catalog.columns ?? []).map((name) => ({ name }));
    }
    if (text.includes('FROM public.schema_migrations')) {
      return (catalog.tags ?? []).map((tag) => ({ tag }));
    }
    if (text.includes('AS kind')) {
      return names.map(([schema, name]) => ({ schema, name, kind: 'table' }));
    }
    if (text.includes('system_status')) {
      return catalog.recorded ? [{ value: catalog.recorded }] : [];
    }
    if (text.includes('AS used')) return [{ used: catalog.workspace ?? false }];
    throw new Error(`unexpected statement: ${text}`);
  };
  const pool = {
    query: (text: string) => Promise.resolve({ rows: answer(text) }),
  } as unknown as Pool;
  return pgRestoreDb(pool, {
    log: pino({ level: 'silent' }),
    appVersion: '1',
    migrations,
  }).target();
}

const surface = {
  tables: ['public.schema_migrations', 'public.users', 'public.workspace', 'public.issues'],
  columns: SURFACE_COLUMNS,
  tags: migrations.map((m) => m.tag),
};
const foreign = (names: string) => ({
  foreign: expect.arrayContaining([expect.stringContaining(names)]) as string[],
});

describe('what a restore may replace', () => {
  it('knows an empty database, and Surface’s with and without a workspace', async () => {
    expect(await target({ tables: [] })).toBe('empty');
    expect(await target({ ...surface, workspace: false })).toBe('empty');
    expect(await target({ ...surface, workspace: true })).toBe('workspace');
  });

  it('refuses another program’s database that also has a schema_migrations table', async () => {
    const rails = {
      tables: ['public.schema_migrations', 'public.orders'],
      columns: ['version'],
    };
    expect(await target(rails)).toEqual(foreign('public.orders'));
  });

  it('refuses one with the same columns and another program’s tags', async () => {
    const other = {
      tables: ['public.schema_migrations', 'public.users'],
      columns: SURFACE_COLUMNS,
      tags: ['0000_init'],
    };
    expect(await target(other)).toEqual(foreign('public.users'));
  });

  it('refuses a table in public that is not Surface’s, in a Surface database', async () => {
    const mixed = { ...surface, workspace: false, tables: [...surface.tables, 'public.orders'] };
    expect(await target(mixed)).toEqual(foreign('public.orders'));
  });

  it('accepts the tables a newer Surface recorded as its own (a failed upgrade)', async () => {
    const newer = {
      ...surface,
      workspace: true,
      tables: [...surface.tables, 'public.system_status', 'public.from_the_next_release'],
      tags: [...surface.tags, '0099_next'],
      recorded: ['table:from_the_next_release'],
    };
    expect(await target(newer)).toBe('workspace');
  });

  it('refuses a program that only has a job queue of its own', async () => {
    expect(await target({ tables: ['pgboss.job'] })).toEqual(foreign('pgboss.job'));
  });
});
