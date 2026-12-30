/**
 * The tables that are Surface's (SPEC-072 §4.6 step 6). A restore replaces only a database whose
 * `public` schema holds these and nothing else.
 */
import { getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import * as schema from './schema/index.js';

/** Every table a migration ever created, and every table of the schema. */
export function surfaceRelations(
  migrations: readonly { readonly statements: readonly string[] }[],
): Set<string> {
  const names = new Set(['schema_migrations']);
  for (const statement of migrations.flatMap((m) => m.statements)) {
    for (const match of statement.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?"?(\w+)"?/gi)) {
      if (match[1]) names.add(match[1]);
    }
  }
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) names.add(getTableName(value));
  }
  return names;
}
