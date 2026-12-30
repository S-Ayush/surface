// PLAN-023 S7: the builder of `issue.search` (SPEC-023 §4.3, §5.3). No database.
import { parseSearchQuery } from '@surface/domain';
import { sql, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { TITLE_TSVECTOR_SQL } from '../src/db/search-sql.js';
import { searchMatches } from '../src/handlers/issues/search-sql.js';

const dialect = new PgDialect();
const VISIBLE = 'visible_marker';
const build = (text: string): { sql: string; params: unknown[] } => {
  const built: SQL = searchMatches(parseSearchQuery(text), sql.raw(VISIBLE));
  return dialect.sqlToQuery(built);
};
const count = (text: string, part: string) => text.split(part).length - 1;

describe('the issue.search SQL', () => {
  it('puts the visibility condition in every branch, with no LIMIT in one', () => {
    expect(count(build('login').sql, VISIBLE)).toBe(3);
    const withIdentifier = build('ENG-12 login').sql;
    expect(count(withIdentifier, VISIBLE)).toBe(4);
    expect(withIdentifier).not.toContain('LIMIT');
    expect(withIdentifier).toContain('DISTINCT ON (id)');
  });

  it('uses the indexed title expression exactly, and guards an empty query', () => {
    const { sql: text } = build('login');
    expect(text).toContain(TITLE_TSVECTOR_SQL);
    expect(count(text, 'numnode(')).toBe(3);
  });

  it('binds every term and never puts user text into the SQL', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 220 }), (raw) => {
        const query = `zzmarker${raw}`;
        const built = build(query);
        expect(built.sql).not.toContain('zzmarker');
        expect(built.sql).toBe(build(query).sql);
      }),
      { seed: 20261230, numRuns: 100 },
    );
  });

  it('matches digits after a hyphen with and without their sign, in every place a term is built', () => {
    const { sql: text, params } = build('utf-8');
    expect(text).toContain("to_tsquery('english'::regconfig, $");
    expect(text).toContain("to_tsquery('english'::regconfig, '-' || $");
    expect(params).toContain('8');
    expect(build('utf-8 guide').sql).toContain("plainto_tsquery('english'::regconfig, $");
    const identifier = build('ENG-1');
    expect(identifier.sql).toContain("WHEN 'signed-prefix' THEN");
    expect(JSON.stringify(identifier.params)).toContain('signed-prefix');
    expect(build('utf 8').sql).not.toContain("'-' || $");
  });

  it('binds user text to to_tsquery only as a parsed run or a quoted, escaped whole', () => {
    const { sql: text, params } = build('a&b|c!d:e');
    expect(params).toContain('e');
    expect(text).toContain("'''' || replace(replace($");
    expect(text).not.toContain('a&b');
  });

  it('matches a joined last token by its parts or whole, in every branch', () => {
    const plain = build('open index ts').sql;
    expect(plain).not.toContain("''':*'");
    const { sql: text, params } = build('open index.ts');
    expect(params).toContain('index.ts');
    expect(text).toContain("|| to_tsquery('english'::regconfig,");
    const identifier = build('ENG-1 index.ts').sql;
    expect(identifier).toContain('AND NOT (term.term_token = $');
  });
});
