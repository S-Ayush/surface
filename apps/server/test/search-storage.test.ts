// PLAN-023 S6a: the Drizzle schema, the migration and the three expressions agree (SPEC-023 §4.2).
//
// Until the search migration is generated again with the D37 expressions (PLAN-023 S6a "As
// built"), the two migration tests below fail: the committed one still has the first form. The
// migration is found by its name (`*_search_storage.sql`), never by a number: its number changes
// when it is generated again.
import { readFileSync, readdirSync } from 'node:fs';
import { getTableColumns, getTableName } from 'drizzle-orm';
import { getTableConfig } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { REQUIRED_EXTENSIONS } from '../src/db/checks.js';
import * as schema from '../src/db/schema/index.js';
import {
  COMMENT_TSVECTOR_SQL,
  DESCRIPTION_TSVECTOR_SQL,
  SEARCH_TEXT_CUT_CHARS,
  SEARCH_TEXT_MAX_BYTES,
  TITLE_TSVECTOR_SQL,
} from '../src/db/search-sql.js';

const migrationsDir = new URL('../migrations/', import.meta.url);
const migrationFiles = readdirSync(migrationsDir).filter((f) => f.endsWith('_search_storage.sql'));
const migration = readFileSync(
  new URL(migrationFiles[0] ?? 'missing_search_storage.sql', migrationsDir),
  'utf8',
);
const statements = migration
  .split('--> statement-breakpoint')
  .map((s) => s.trim())
  .filter((s) => s !== '');

describe('search storage (SPEC-023 §4.2, D34)', () => {
  it('declares generated search_vector columns and a GIN index on both server-only text tables', () => {
    for (const table of [schema.issueSearchText, schema.commentSearchText]) {
      const name = getTableName(table);
      const column = getTableColumns(table).searchVector;
      expect(column.generated?.type, name).toBe('always');
      expect(column.getSQLType(), name).toBe('tsvector');
      expect(
        getTableConfig(table).indexes.map((i) => i.config.name),
        name,
      ).toContain(`${name}_search_vector_idx`);
    }
  });

  it('indexes the normalised title on issues without adding a column', () => {
    const names = getTableConfig(schema.issues).indexes.map((i) => i.config.name);
    expect(names).toContain('issues_title_tsv_idx');
    expect(names).toContain('issues_title_trgm_idx');
  });

  it('adds no search column to any synced table', () => {
    for (const table of [schema.issues, schema.comments, schema.reactions]) {
      const columns = Object.keys(getTableColumns(table));
      expect(columns.filter((n) => /search|vector/i.test(n))).toEqual([]);
    }
  });

  it('creates both generated columns with the same expressions as the schema', () => {
    expect(statements).toContain(
      `ALTER TABLE "issue_search_text" ADD COLUMN "search_vector" "tsvector" GENERATED ALWAYS AS (${DESCRIPTION_TSVECTOR_SQL}) STORED NOT NULL;`,
    );
    expect(statements).toContain(
      `ALTER TABLE "comment_search_text" ADD COLUMN "search_vector" "tsvector" GENERATED ALWAYS AS (${COMMENT_TSVECTOR_SQL}) STORED NOT NULL;`,
    );
  });

  it('creates all three indexes, each on the right table and column or expression', () => {
    expect(statements).toContain(
      'CREATE INDEX "issue_search_text_search_vector_idx" ON "issue_search_text" USING gin ("search_vector");',
    );
    expect(statements).toContain(
      'CREATE INDEX "comment_search_text_search_vector_idx" ON "comment_search_text" USING gin ("search_vector");',
    );
    expect(statements).toContain(
      `CREATE INDEX "issues_title_tsv_idx" ON "issues" USING gin (${TITLE_TSVECTOR_SQL});`,
    );
    expect(statements.filter((s) => s.startsWith('CREATE INDEX'))).toHaveLength(3);
  });

  it('adds no extension', () => {
    expect([...REQUIRED_EXTENSIONS]).toEqual(['pg_trgm']);
    expect(migration).not.toMatch(/CREATE EXTENSION/i);
  });
});

describe('the size limit on indexed text (SPEC-023 §4.2, D37)', () => {
  it('uses the numbers the user chose, and a cut that is never longer than the limit', () => {
    expect(SEARCH_TEXT_MAX_BYTES).toBe(204_800);
    expect(SEARCH_TEXT_CUT_CHARS).toBe(51_200);
    // A character is at most 4 bytes in UTF-8, so the cut text is under the limit the proof uses.
    expect(SEARCH_TEXT_CUT_CHARS * 4).toBeLessThanOrEqual(SEARCH_TEXT_MAX_BYTES);
  });

  it.each([
    ['description', DESCRIPTION_TSVECTOR_SQL, 'description_text'],
    ['comment', COMMENT_TSVECTOR_SQL, 'text'],
  ])('cuts a %s only past the limit, and never changes text under it', (_name, sql, column) => {
    const nfc = `normalize(${column}, NFC)`;
    expect(sql).toBe(
      `to_tsvector('english'::regconfig, CASE WHEN octet_length(${nfc}) > 204800 THEN left(${nfc}, 51200) ELSE ${nfc} END)`,
    );
    // Over means strictly more: exactly 204,800 bytes is indexed whole.
    expect(sql).toContain('> 204800');
    expect(sql).not.toContain('>= 204800');
    // The cut counts characters, not bytes, and the other branch is the plain NFC text.
    expect(sql).toContain(`left(${nfc}, 51200)`);
    expect(sql.endsWith(`ELSE ${nfc} END)`)).toBe(true);
  });

  it('leaves titles alone: the title expression is the plain NFC text', () => {
    expect(TITLE_TSVECTOR_SQL).toBe(`to_tsvector('english'::regconfig, normalize(title, NFC))`);
  });

  it('writes every expression with the english regconfig and only these functions', () => {
    for (const sql of [TITLE_TSVECTOR_SQL, DESCRIPTION_TSVECTOR_SQL, COMMENT_TSVECTOR_SQL]) {
      expect(sql.startsWith(`to_tsvector('english'::regconfig, `)).toBe(true);
      const functions = new Set(sql.match(/[a-z_]+(?=\()/g));
      expect([...functions].sort()).toEqual(
        [...functions]
          .filter((f) => ['to_tsvector', 'normalize', 'octet_length', 'left'].includes(f))
          .sort(),
      );
    }
  });
});
