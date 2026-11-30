// PLAN-023 S5, SPEC-023 §3.3 and §4.3: the parser never throws, and what it returns is safe to
// bind into `to_tsquery` (AC-5, AC-37, AC-38 parse parts, E52).
import fc from 'fast-check';
import { propertyParameters } from '@surface/config/properties';
import { describe, expect, it } from 'vitest';
import { parseSearchQuery, type SearchQuery } from './search-query.js';

const SYNTAX = [
  '&',
  '|',
  '!',
  '(',
  ')',
  ':',
  '*',
  "'",
  '\\',
  '<',
  '>',
  '"',
  ' ',
  '\u02bc',
  '\u2019',
  '\uff06',
  '\uff1a',
];
const PIECES = [
  ...SYNTAX,
  '\0',
  '\ud800',
  '\udc00',
  '\u0301',
  'e',
  'e\u0301',
  '\u00e9',
  'eng-12',
  'ENG12',
  '\u0939\u093f\u0928\u094d\u0926\u0940',
  '\u{1d54f}',
  '7',
  '-',
];

/** Strings built from the awkward pieces, plus anything at all (lone surrogates included). */
const queryText = fc.oneof(
  fc.array(fc.constantFrom(...PIECES), { maxLength: 60 }).map((parts) => parts.join('')),
  fc.string({ unit: 'binary', maxLength: 260 }),
);

const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

describe('parseSearchQuery properties', () => {
  it('never throws, and no part holds a NUL or an unpaired surrogate', () => {
    fc.assert(
      fc.property(queryText, (text) => {
        const parse = parseSearchQuery(text);
        const parts = [...parse.words, ...parse.phrases, ...(parse.prefix ? [parse.prefix] : [])];
        for (const part of [...parts, ...parse.terms.map((t) => t.text)]) {
          expect(part).not.toContain('\0');
          expect(LONE_SURROGATE.test(part)).toBe(false);
        }
      }),
      propertyParameters({ numRuns: 3000, seed: 230501 }),
    );
  });

  it('gives a prefix of word characters only, with no to_tsquery syntax', () => {
    fc.assert(
      fc.property(queryText, (text) => {
        const { prefix } = parseSearchQuery(text);
        if (prefix === undefined) return;
        expect(prefix).toMatch(/^[\p{L}\p{N}\p{M}]+$/u);
        expect(prefix).not.toMatch(/[&|!():*'\\<>"\s]/u);
      }),
      propertyParameters({ numRuns: 3000, seed: 230502 }),
    );
  });

  it('never splits an unquoted last token inside a run of word characters', () => {
    fc.assert(
      fc.property(queryText, (text) => {
        const parse = parseSearchQuery(text);
        // The last unquoted token is cut into whole runs: no run starts with a mark. (A middle
        // word stays as typed.)
        const last = parse.terms.find((term) => term.kind === 'prefix');
        if (last === undefined) return;
        for (const term of parse.terms.filter((t) => t.token === last.token)) {
          expect(term.text).toMatch(/^[\p{L}\p{N}]/u);
        }
      }),
      propertyParameters({ numRuns: 2000, seed: 230503 }),
    );
  });

  it('is idempotent over its own re-join', () => {
    const rejoin = (parse: SearchQuery): string => {
      const quoted = parse.phrases.map((phrase) => `"${phrase}"`);
      // A trailing "-" keeps the last word a word when there is no prefix.
      const end = parse.prefix === undefined ? '-' : parse.prefix;
      return [...parse.words, ...quoted, end].join(' ');
    };
    const shape = (parse: SearchQuery): unknown => [parse.words, parse.phrases, parse.prefix];
    fc.assert(
      fc.property(queryText, (text) => {
        const once = parseSearchQuery(text);
        if (Array.from(rejoin(once)).length > 200) return;
        expect(shape(parseSearchQuery(rejoin(once)))).toEqual(shape(once));
      }),
      propertyParameters({ numRuns: 2000, seed: 230504 }),
    );
  });

  it('lists each identifier once, with no limit, and every token index points at its text', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.constantFrom('ab', 'ENG', 'xyz'), fc.integer({ min: 1, max: 99 })), {
          maxLength: 60,
        }),
        (pairs) => {
          const query = pairs.map(([key, n]) => `${key}-${n}`).join(' ');
          const parse = parseSearchQuery(query);
          const limited = Array.from(query).slice(0, 200).join('').trim();
          const expected = new Set(
            limited
              .split(/\s+/u)
              .filter((token) => token !== '')
              .map((token) => token.toUpperCase()),
          );
          expect(parse.identifiers).toHaveLength(expected.size);
          expect(new Set(parse.identifiers.map((i) => `${i.key}-${i.number}`))).toEqual(expected);
          for (const identifier of parse.identifiers) {
            for (const token of identifier.tokens) {
              const texts = parse.terms.filter((t) => t.token === token).map((t) => t.text);
              // A middle token stays as typed (`eng-12`); the last is split into runs.
              expect(texts.join('').toUpperCase().replace('-', '')).toBe(
                `${identifier.key}${identifier.number}`,
              );
            }
          }
        },
      ),
      propertyParameters({ numRuns: 500, seed: 230505 }),
    );
  });

  it('keeps all the identifiers of a 200-character query', () => {
    const query = Array.from({ length: 33 }, (_, i) => `ab-${i + 1}`).join(' ');
    const trimmed = Array.from(query).slice(0, 200).join('').trim().split(' ');
    expect(parseSearchQuery(query).identifiers).toHaveLength(trimmed.length);
  });
});
