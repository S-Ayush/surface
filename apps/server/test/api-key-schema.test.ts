// PLAN-060 S3a, SPEC-060 §4.1 and §6.1: the shape of the Drizzle tables for API keys. No Postgres:
// the CHECKs are read as the SQL they render to. That they hold in Postgres, and that the
// migration (`0019_api_keys`) matches these tables, is shown by applying it (the migration checks
// in PLAN-060's S3a "As built" note, which also has the test results).
//
// What drizzle-orm 0.45.4 does with names (read in its source, not assumed):
// - `column.name` is the TypeScript key (`keyHash`): `ColumnBuilder.setName` copies the key into
//   `config.name` when no name was given (column-builder.js), and `keyAsName` stays true. The
//   snake_case name only exists when SQL is built: `CasingCache.getColumnCasing` (casing.js).
//   That is what `DbName` below calls, the same class `PgDialect` uses for its SQL.
// - An index's columns are `IndexedColumn`s that carry the key and `keyAsName` (indexes.js), so
//   they are matched back to the table's real columns and named the same way.
// - A foreign key left without an action reports `'no action'`, never undefined
//   (`ForeignKeyBuilder._onDelete` starts at "no action", pg-core/foreign-keys.js).
// - `sqlToQuery` writes a column inside a CHECK with its table in front (`"api_keys"."permissions"`,
//   sql/sql.js, `invokeSource` unset) and without it for an index's WHERE (`invokeSource` is
//   "indexes"). The expectations below say so literally.
import { KEY_PERMISSIONS } from '@surface/domain';
import { getTableName } from 'drizzle-orm';
import { CasingCache } from 'drizzle-orm/casing';
import { getTableConfig, PgDialect } from 'drizzle-orm/pg-core';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import {
  API_KEY_PERMISSION_VALUES,
  apiKeys,
  apiSettings,
  issueHistory,
} from '../src/db/schema/index.js';
import { SYNCED_MODELS } from '../src/sync/models.js';

const DIALECT = new PgDialect({ casing: 'snake_case' });
const CASING = new CasingCache('snake_case');

/** The column's name in the database. */
const dbName = (column: PgColumn): string => CASING.getColumnCasing(column);

/** The database names of a table's columns, sorted. */
function dbColumns(table: PgTable): string[] {
  return getTableConfig(table).columns.map(dbName).sort();
}

/** The database names of an index's columns: each key is matched back to the table's column. */
function indexColumns(table: PgTable, indexName: string): string[] {
  const config = getTableConfig(table);
  const found = config.indexes.find((i) => i.config.name === indexName);
  if (found === undefined) throw new Error(`no index ${indexName}`);
  return found.config.columns.map((c) => {
    const key = 'name' in c ? c.name : undefined;
    const real = config.columns.find((col) => col.name === key);
    if (real === undefined) throw new Error(`index ${indexName} has a column that is no column`);
    return dbName(real);
  });
}

/** The text of each CHECK, whitespace collapsed (the source breaks lines inside them). */
function checks(table: PgTable): Record<string, string> {
  return Object.fromEntries(
    getTableConfig(table).checks.map((c) => [
      c.name,
      DIALECT.sqlToQuery(c.value).sql.replace(/\s+/g, ' ').trim(),
    ]),
  );
}

function check(table: PgTable, name: string): string {
  const found = checks(table)[name];
  if (found === undefined) throw new Error(`no check ${name}`);
  return found;
}

/** `"api_keys"."permissions"`, as `sqlToQuery` writes a column inside a CHECK. */
const k = (column: string) => `"api_keys"."${column}"`;

// Written by hand, not taken from the schema or the domain.
const PERMISSIONS = ['read', 'write', 'admin', 'create_issues', 'create_comments'];

describe('api_keys (SPEC-060 §4.1)', () => {
  const config = getTableConfig(apiKeys);
  const column = (key: string) => {
    const found = config.columns.find((c) => dbName(c) === key);
    if (found === undefined) throw new Error(`no column ${key}`);
    return found;
  };

  it('has the columns of §4.1 and no others, under their database names', () => {
    expect(dbColumns(apiKeys)).toEqual(
      [
        'allow_destructive',
        'created_at',
        'id',
        'key_hash',
        'last_used_at',
        'name',
        'permissions',
        'prefix',
        'revoked_at',
        'revoked_by_id',
        'team_ids',
        'user_id',
      ].sort(),
    );
  });

  it('makes null mean something only in permissions and team_ids, and nowhere else', () => {
    const nullable = config.columns.filter((c) => !c.notNull).map(dbName);
    expect(nullable.sort()).toEqual(
      ['last_used_at', 'permissions', 'revoked_at', 'revoked_by_id', 'team_ids'].sort(),
    );
    expect(column('allow_destructive').default).toBe(false);
  });

  it('is server-only: not a synced model, and with no sync_groups column', () => {
    const synced = Object.values(SYNCED_MODELS).map((m) => getTableName(m.table));
    expect(synced).not.toContain('api_keys');
    expect(synced).not.toContain('api_settings');
    // No sync_groups column: the exact lists of columns here and below leave no room for one.
  });

  it('stores only a hash: a unique index on key_hash, and no column that could hold a token', () => {
    const unique = config.indexes.find((i) => i.config.name === 'api_keys_key_hash_idx');
    expect(unique?.config.unique).toBe(true);
    expect(indexColumns(apiKeys, 'api_keys_key_hash_idx')).toEqual(['key_hash']);
    // No `token` or `secret` column: the exact list in the first test covers it.
  });

  it('indexes a user’s active keys, for the 50-key count and a reset’s revoke', () => {
    const index = config.indexes.find((i) => i.config.name === 'api_keys_user_active_idx');
    expect(indexColumns(apiKeys, 'api_keys_user_active_idx')).toEqual(['user_id']);
    expect(index?.config.unique).toBeFalsy();
    if (index?.config.where === undefined) throw new Error('the active-keys index has no WHERE');
    // An index's WHERE is written without the table in front (`invokeSource: 'indexes'`).
    expect(DIALECT.sqlToQuery(index.config.where, 'indexes').sql).toBe('"revoked_at" IS NULL');
  });

  it('points at users with RESTRICT: rows are never deleted', () => {
    const fks = config.foreignKeys.map((fk) => {
      const ref = fk.reference();
      return [
        ref.columns.map(dbName).join(),
        getTableName(ref.foreignTable),
        ref.foreignColumns.map(dbName).join(),
        fk.onDelete,
        fk.onUpdate,
      ];
    });
    expect(fks.sort()).toEqual([
      ['revoked_by_id', 'users', 'id', 'restrict', 'no action'],
      ['user_id', 'users', 'id', 'restrict', 'no action'],
    ]);
  });

  it('refuses an empty, unknown or repeated permissions list, and accepts null', () => {
    const list = PERMISSIONS.map((v) => `'${v}'`).join(', ');
    const present = PERMISSIONS.map((v) => `('${v}' = ANY(${k('permissions')}))::int`).join(' + ');
    // No repeats: distinct values present = length. A CHECK can't hold a subquery.
    expect(check(apiKeys, 'api_keys_permissions_check')).toBe(
      `${k('permissions')} IS NULL OR ( cardinality(${k('permissions')}) >= 1 ` +
        `AND ${k('permissions')} <@ ARRAY[${list}]::text[] ` +
        `AND cardinality(${k('permissions')}) = ( ${present} ) )`,
    );
  });

  it('allows allow_destructive only with full access, write or admin', () => {
    expect(check(apiKeys, 'api_keys_allow_destructive_check')).toBe(
      `NOT ${k('allow_destructive')} OR ${k('permissions')} IS NULL OR ` +
        `${k('permissions')} && ARRAY['write', 'admin']::text[]`,
    );
  });

  it('refuses an empty team_ids list: empty must never become "every team"', () => {
    expect(check(apiKeys, 'api_keys_team_ids_check')).toBe(
      `${k('team_ids')} IS NULL OR cardinality(${k('team_ids')}) >= 1`,
    );
  });

  it('allows revoked_by_id only on a revoked key', () => {
    expect(check(apiKeys, 'api_keys_revoked_check')).toBe(
      `${k('revoked_by_id')} IS NULL OR ${k('revoked_at')} IS NOT NULL`,
    );
  });

  it('has exactly these four checks', () => {
    expect(Object.keys(checks(apiKeys)).sort()).toEqual([
      'api_keys_allow_destructive_check',
      'api_keys_permissions_check',
      'api_keys_revoked_check',
      'api_keys_team_ids_check',
    ]);
  });

  it('lists exactly the permissions the domain defines, in its order', () => {
    // The CHECK is built from the schema's list and the handlers validate against the domain's:
    // two lists that drifted apart would store keys the API refuses, or the reverse.
    expect([...API_KEY_PERMISSION_VALUES]).toEqual([...KEY_PERMISSIONS]);
    expect([...API_KEY_PERMISSION_VALUES]).toEqual(PERMISSIONS);
  });
});

describe('api_settings (SPEC-060 §6.1)', () => {
  it('is one row, with Members allowed to create keys by default', () => {
    const config = getTableConfig(apiSettings);
    expect(dbColumns(apiSettings)).toEqual(['id', 'member_keys_enabled', 'updated_at'].sort());
    const flag = config.columns.find((c) => dbName(c) === 'member_keys_enabled');
    if (flag === undefined) throw new Error('no member_keys_enabled column');
    expect(flag.default).toBe(true);
    // Unlike api_keys' checks, this one names no column of its own table: a bare `id`.
    expect(checks(apiSettings)).toEqual({ api_settings_single_row_check: 'id = 1' });
  });
});

describe('issue_history.api_key_id', () => {
  it('has a foreign key to api_keys with no ON DELETE action (SPEC-060 §4.1)', () => {
    const toKeys = getTableConfig(issueHistory).foreignKeys.filter(
      (f) => getTableName(f.reference().foreignTable) === 'api_keys',
    );
    expect(
      toKeys.map((f) => [
        f.reference().columns.map(dbName).join(),
        f.reference().foreignColumns.map(dbName).join(),
        // Drizzle reports "no action" for an unset rule; drizzle-kit writes `ON DELETE no action`
        // and Postgres uses NO ACTION.
        f.onDelete,
        f.onUpdate,
      ]),
    ).toEqual([['api_key_id', 'id', 'no action', 'no action']]);
  });
});
