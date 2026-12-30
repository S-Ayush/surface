// SPEC-072 §4.6 step 6: a restore knows and drops what is Surface's in `public` only. A migration
// that made something elsewhere would survive a restore and break the next upgrade.
import { describe, expect, it } from 'vitest';
import { loadMigrations } from '../src/db/migrate.js';

const NAME = String.raw`(?:"([^"]+)"|([a-z_][a-z0-9_$]*))`;
const CREATED = new RegExp(
  String.raw`\b(?:CREATE|ALTER)\s+(?:OR\s+REPLACE\s+)?(?:UNIQUE\s+|UNLOGGED\s+|MATERIALIZED\s+)?` +
    String.raw`(?:TABLE|VIEW|SEQUENCE|TYPE|DOMAIN|FUNCTION|PROCEDURE|AGGREGATE|TRIGGER)\s+` +
    String.raw`(?:IF\s+(?:NOT\s+)?EXISTS\s+)?(?:ONLY\s+)?${NAME}\s*\.`,
  'gi',
);

/** What in `sql` makes or moves an object outside `public`. */
function outsidePublic(sql: string): string[] {
  const code = sql.replace(/--[^\n]*/g, '').replace(/'(?:[^']|'')*'/g, "''");
  const found: string[] = [];
  for (const match of code.matchAll(CREATED)) {
    if ((match[1] ?? match[2])?.toLowerCase() !== 'public') found.push(match[0]);
  }
  for (const pattern of [/\bCREATE\s+SCHEMA\b/i, /\bSET\s+SCHEMA\b/i, /\bsearch_path\b/i]) {
    const match = pattern.exec(code);
    if (match) found.push(match[0]);
  }
  return found;
}

describe('the migrations', () => {
  it('create objects only in public', () => {
    const found = loadMigrations().flatMap(({ tag, statements }) =>
      statements.flatMap(outsidePublic).map((what) => `${tag}: ${what}`),
    );
    expect(found).toEqual([]);
  });

  it.each([
    'CREATE SCHEMA audit',
    'CREATE TABLE "audit"."log" (id int)',
    'CREATE TABLE IF NOT EXISTS audit.log (id int)',
    "CREATE TYPE audit.kind AS ENUM ('a')",
    'CREATE OR REPLACE FUNCTION audit.touch() RETURNS trigger',
    'ALTER TABLE public.log SET SCHEMA audit',
    'SET LOCAL search_path = audit',
  ])('would be caught: %s', (sql) => {
    expect(outsidePublic(sql)).not.toEqual([]);
  });

  it('may name public', () => {
    expect(outsidePublic('ALTER TABLE "public"."users" ADD COLUMN a int')).toEqual([]);
  });
});
