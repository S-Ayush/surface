/**
 * What is Surface's in a database (SPEC-072 §4.6 step 6). A restore replaces only one whose
 * `public` schema holds these and nothing else: the tables this build knows, and whatever the
 * migrations recorded as they made it.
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

/**
 * Everything a program has made outside the system schemas: relations (a column's own sequence
 * goes with its table), and routines and types in `public`. Extensions' objects aren't ours to
 * judge.
 */
export const OBJECTS_SQL = `
  SELECT n.nspname AS schema, c.relname AS name,
         CASE c.relkind WHEN 'S' THEN 'sequence' WHEN 'v' THEN 'view'
           WHEN 'm' THEN 'materialized view' WHEN 'f' THEN 'foreign table' ELSE 'table' END AS kind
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

export interface CatalogObject {
  schema: string;
  name: string;
  /** `table`, `view`, `materialized view`, `foreign table`, `sequence`, `function` or `type`. */
  kind: string;
}

/** How an object of `public` is written in `system_status.relations`. */
export const relationKey = ({ kind, name }: Pick<CatalogObject, 'kind' | 'name'>) =>
  `${kind}:${name}`;
