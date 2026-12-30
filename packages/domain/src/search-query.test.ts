// PLAN-023 S5, SPEC-023 §3.3 and §4.3: AC-5, AC-37 (parse part), AC-38 (parse part), E7, E9, E52.
import { describe, expect, it } from 'vitest';
import { SEARCH_CASES } from './search-cases.js';
import {
  MAX_ISSUE_NUMBER,
  parseIdentifierQuery,
  parseSearchQuery,
  searchWordLength,
  termsWithout,
} from './search-query.js';

const RUN = /(?:[\p{L}\p{N}]\p{M}*)+/gu;
const STOP = new Set(['a', 'an', 'and', 'for', 'in', 'is', 'of', 'on', 'or', 'the', 'to', 'with']);

/** A small reference matcher for the shared case table: D29 over the title and the identifier. */
function matches(query: string, issue: { identifier: string; title: string }): boolean {
  const parse = parseSearchQuery(query);
  const title = (issue.title.normalize('NFC').toLowerCase().match(RUN) ?? []) as string[];
  const hasRuns = (runs: string[]): boolean => {
    if (runs.length === 0) return true;
    for (let i = 0; i + runs.length <= title.length; i += 1) {
      if (runs.every((run, k) => title[i + k] === run)) return true;
    }
    return false;
  };
  const tokens = new Set(parse.terms.map((term) => term.token));
  for (const identifier of parse.identifiers) for (const t of identifier.tokens) tokens.add(t);
  let counted = false;
  for (const token of tokens) {
    const identifier = parse.identifiers.find((i) => i.tokens.includes(token));
    if (identifier !== undefined && `${identifier.key}-${identifier.number}` === issue.identifier) {
      counted = true;
      continue;
    }
    for (const term of parse.terms.filter((t) => t.token === token)) {
      const runs = term.text.normalize('NFC').toLowerCase().match(RUN) ?? [];
      if (term.kind === 'prefix' && STOP.has(term.text)) {
        continue;
      } else if (term.kind === 'prefix') {
        counted = true;
        if (!title.some((word) => word.startsWith(term.text))) return false;
      } else if (term.kind === 'word' && runs.every((run) => STOP.has(run))) {
        continue;
      } else {
        counted = true;
        if (!hasRuns(runs)) return false;
      }
    }
  }
  return counted;
}

describe('the shared case table (search-cases.ts)', () => {
  for (const searchCase of SEARCH_CASES) {
    it(`finds the right issues: ${searchCase.name}`, () => {
      const found = searchCase.issues.filter((issue) => matches(searchCase.query, issue));
      expect(found.map((issue) => issue.id).sort()).toEqual([...searchCase.expected].sort());
      if (searchCase.identifierCount !== undefined) {
        expect(parseSearchQuery(searchCase.query).identifiers).toHaveLength(
          searchCase.identifierCount,
        );
      }
    });
  }
});

describe('words, phrases and the prefix', () => {
  it('splits the last token at non-word characters (co-op)', () => {
    const parse = parseSearchQuery('co-op');
    expect(parse.words).toEqual(['co']);
    expect(parse.prefix).toBe('op');
  });

  it('reads a half-typed word as the prefix', () => {
    const parse = parseSearchQuery('login redir');
    expect(parse.words).toEqual(['login']);
    expect(parse.prefix).toBe('redir');
  });

  it('keeps the syntax characters out of every word, phrase and prefix (E52)', () => {
    const parse = parseSearchQuery('a&b|c!d:e "x y"');
    expect(parse.words).toEqual(['a', 'b', 'c', 'd']);
    expect(parse.prefix).toBe('e');
    expect(parse.phrases).toEqual(['x y']);
  });

  it('runs an unclosed quote to the end (E7)', () => {
    expect(parseSearchQuery('fix "login redirect').phrases).toEqual(['login redirect']);
    expect(parseSearchQuery('fix "login redirect').words).toEqual([]);
    expect(parseSearchQuery('fix "login redirect').prefix).toBe('fix');
  });

  it('gives no terms for an empty or blank query', () => {
    for (const text of ['', '   ', '""', '"']) {
      const parse = parseSearchQuery(text);
      expect(parse.terms).toEqual([]);
      expect(parse.identifiers).toEqual([]);
      expect(parse.prefix).toBeUndefined();
    }
  });

  it('lowercases the prefix only', () => {
    const parse = parseSearchQuery('Login Redir');
    expect(parse.words).toEqual(['Login']);
    expect(parse.prefix).toBe('redir');
  });
});

describe('the last word is only ever the parse prefix (§4.3)', () => {
  it('keeps a word before a lone dash as a word, with no prefix', () => {
    const parse = parseSearchQuery('login -');
    expect(parse.words).toEqual(['login']);
    expect(parse.phrases).toEqual([]);
    expect(parse.prefix).toBeUndefined();
    expect(parse.terms).toEqual([{ kind: 'word', text: 'login', token: 0 }]);
  });

  it('makes the last unquoted word the prefix even when a phrase follows', () => {
    const parse = parseSearchQuery('login "x y"');
    expect(parse.words).toEqual([]);
    expect(parse.phrases).toEqual(['x y']);
    expect(parse.prefix).toBe('login');
    expect(parse.terms).toEqual([
      { kind: 'prefix', text: 'login', token: 0 },
      { kind: 'phrase', text: 'x y', token: 1 },
    ]);
  });
});

describe('the NFC and NFD strings of the shared cases really differ (D34)', () => {
  it('uses a different title and a different query in each form', () => {
    const named = (name: string) => {
      const found = SEARCH_CASES.find((c) => c.name === name);
      if (found === undefined) throw new Error(`missing case ${name}`);
      return { query: found.query, title: found.issues[0]?.title ?? '' };
    };
    const nfcNfc = named('NFC title, NFC query');
    const nfcNfd = named('NFC title, NFD query');
    const nfdNfc = named('NFD title, NFC query');
    expect(nfdNfc.title).not.toBe(nfcNfc.title);
    expect(nfcNfd.query).not.toBe(nfcNfc.query);
    expect(nfdNfc.title.normalize('NFC')).toBe(nfcNfc.title);
    expect(nfcNfd.query.normalize('NFC')).toBe(nfcNfc.query);
    expect(nfcNfc.title.normalize('NFD')).not.toBe(nfcNfc.title);
  });
});

describe('the 200-character limit (D34)', () => {
  it('counts the original before NFC', () => {
    // 150 decomposed é are 300 UTF-16 units but 150 code points per two: count code points.
    const text = 'e\u0301'.repeat(150);
    const parse = parseSearchQuery(text);
    // 200 code points are 100 decomposed letters, which compose to 100 characters.
    expect(parse.prefix).toBe('\u00e9'.repeat(100));
  });

  it('cuts between two halves of a surrogate pair into a space, not a pair', () => {
    // 199 letters then a pair: 200 code points keep the whole pair.
    expect(parseSearchQuery('a'.repeat(199) + '\u{1d54f}').prefix).toBe(
      'a'.repeat(199) + '\u{1d54f}',
    );
    // 200 letters then a pair: the pair is cut off whole.
    expect(parseSearchQuery('a'.repeat(200) + '\u{1d54f}').prefix).toBe('a'.repeat(200));
  });

  it('answers a very long input quickly', () => {
    expect(parseSearchQuery('word '.repeat(2_000_000)).terms.length).toBeLessThanOrEqual(40);
  });

  it('keeps at most 200 characters of a plain query', () => {
    expect(parseSearchQuery('a'.repeat(300)).prefix).toBe('a'.repeat(200));
  });
});

describe('letters in any script and combining marks (D34, AC-5)', () => {
  it('keeps umlaut and sharp-s words whole', () => {
    expect(parseSearchQuery('M\u00fcller straße x').words).toEqual(['M\u00fcller', 'straße']);
    expect(parseSearchQuery('x M\u00fcller').prefix).toBe('m\u00fcller');
    expect(parseSearchQuery('x straße').prefix).toBe('straße');
  });

  it('gives the NFC and NFD forms of a query the same parse', () => {
    const nfc = parseSearchQuery('caf\u00e9 r\u00e9sum\u00e9');
    const nfd = parseSearchQuery('cafe\u0301 re\u0301sume\u0301');
    expect(nfd).toEqual(nfc);
  });

  it('keeps a Devanagari word as one word', () => {
    expect(parseSearchQuery('हिन्दी x').words).toEqual(['हिन्दी']);
    expect(parseSearchQuery('हिन्दी').prefix).toBe('हिन्दी');
  });

  it('reads CJK and Arabic words as words', () => {
    expect(parseSearchQuery('東京 مرحبا').words).toEqual(['東京']);
    expect(parseSearchQuery('東京 مرحبا').prefix).toBe('مرحبا');
  });

  it('treats a modifier letter as a letter, not as an apostrophe', () => {
    expect(parseSearchQuery('don\u02bct').prefix).toBe('don\u02bct');
  });

  it('separates words at a mark with no letter or digit before it', () => {
    expect(parseSearchQuery('ab \u0301cd').prefix).toBe('cd');
    expect(parseSearchQuery('ab-\u0301cd').words).toEqual(['ab']);
  });

  it('counts letters and digits only, before lowercasing', () => {
    expect(searchWordLength('Istanbul')).toBe(8);
    expect(searchWordLength('\u0130stanbul')).toBe(8);
    expect(searchWordLength('cafe\u0301')).toBe(4);
    expect(searchWordLength('caf\u00e9')).toBe(4);
    expect(searchWordLength('a-b')).toBe(2);
  });
});

describe('NUL and unpaired surrogates become spaces', () => {
  it('splits a word at a NUL', () => {
    const parse = parseSearchQuery('ab\0cd ef');
    expect(parse.words).toEqual(['ab', 'cd']);
    expect(parse.prefix).toBe('ef');
  });

  it('splits a word at a lone surrogate', () => {
    expect(parseSearchQuery('ab\ud800cd').words).toEqual(['ab']);
    expect(parseSearchQuery('ab\ud800cd').prefix).toBe('cd');
    expect(parseSearchQuery('ab\udc00cd').prefix).toBe('cd');
  });

  it('keeps a valid surrogate pair', () => {
    expect(parseSearchQuery('\u{1d54f}x').prefix).toBe('\u{1d54f}x');
  });

  it('gives no terms for only NULs and surrogates', () => {
    expect(parseSearchQuery('\0\ud800\0\udc00\0').terms).toEqual([]);
  });
});

describe('identifiers (D29, AC-37, E9)', () => {
  it('parses the three forms of one identifier', () => {
    expect(parseIdentifierQuery('ENG-123')).toEqual({ key: 'ENG', number: 123 });
    expect(parseIdentifierQuery('eng-123')).toEqual({ key: 'ENG', number: 123 });
    expect(parseIdentifierQuery('eng123')).toEqual({ key: 'ENG', number: 123 });
  });

  it.each([
    ['e-1'],
    ['engine-1'],
    ['eng-0'],
    ['eng-012'],
    ['eng-'],
    ['eng-1a'],
    ['eng--1'],
    ['1-23'],
    ['eng-\uff11'],
    ['eng-2147483648'],
    [''],
  ])('does not take %s as an identifier', (text) => {
    expect(parseIdentifierQuery(text)).toBeNull();
  });

  it('takes the largest integer', () => {
    expect(parseIdentifierQuery(`eng-${MAX_ISSUE_NUMBER}`)).toEqual({
      key: 'ENG',
      number: MAX_ISSUE_NUMBER,
    });
  });

  it('leaves abc123 to the caller (E9): it parses, the store decides', () => {
    expect(parseIdentifierQuery('abc123')).toEqual({ key: 'ABC', number: 123 });
  });

  it('finds one identifier and leaves the other terms (eng-12 login)', () => {
    const parse = parseSearchQuery('eng-12 login');
    expect(parse.identifiers).toEqual([{ key: 'ENG', number: 12, tokens: [0] }]);
    const [identifier] = parse.identifiers;
    if (identifier === undefined) throw new Error('expected an identifier');
    expect(termsWithout(parse, identifier).map((term) => term.text)).toEqual(['login']);
  });

  it('keeps an identifier-shaped token in the terms as typed', () => {
    const parse = parseSearchQuery('eng-12 login');
    expect(parse.words).toEqual(['eng-12']);
    expect(parse.terms.map((term) => term.text)).toEqual(['eng-12', 'login']);
  });

  it('finds several identifiers at any position', () => {
    const parse = parseSearchQuery('login ENG-12 fails eng13');
    expect(parse.identifiers.map((i) => `${i.key}-${i.number}`)).toEqual(['ENG-12', 'ENG-13']);
  });

  it('counts a repeated identifier once and lists every token', () => {
    const parse = parseSearchQuery('eng-12 x ENG12');
    expect(parse.identifiers).toEqual([{ key: 'ENG', number: 12, tokens: [0, 2] }]);
  });

  it('takes a quoted phrase as an identifier only when the whole phrase is one', () => {
    expect(parseSearchQuery('"ENG-12"').identifiers).toHaveLength(1);
    expect(parseSearchQuery('"ENG-12"').terms).toEqual([
      { kind: 'phrase', text: 'ENG-12', token: 0 },
    ]);
    expect(parseSearchQuery('"ENG-12 login"').identifiers).toEqual([]);
  });

  it('reads the half-typed last token as an identifier and as text', () => {
    const parse = parseSearchQuery('eng-1');
    expect(parse.identifiers).toEqual([{ key: 'ENG', number: 1, tokens: [0] }]);
    expect(parse.words).toEqual(['eng']);
    expect(parse.prefix).toBe('1');
  });

  it('keeps eight identifiers and as many as 200 characters allow', () => {
    expect(parseSearchQuery('aa-1 bb-2 cc-3 dd-4 ee-5 ff-6 gg-7 hh-8').identifiers).toHaveLength(8);
    const many = Array.from({ length: 40 }, (_, i) => `ab-${i + 1}`)
      .join(' ')
      .slice(0, 200);
    const parse = parseSearchQuery(many);
    expect(parse.identifiers.length).toBeGreaterThan(30);
  });

  it('takes a number above the integer range as a word, without error', () => {
    const parse = parseSearchQuery('eng-2147483648 x');
    expect(parse.identifiers).toEqual([]);
    expect(parse.words).toEqual(['eng-2147483648']);
  });
});

describe('digits after a hyphen in the last token', () => {
  const signed = (query: string) =>
    parseSearchQuery(query).terms.map((term) => [term.text, term.signed === true]);

  it('marks them, in the last token only', () => {
    expect(signed('ENG-1')).toEqual([
      ['ENG', false],
      ['1', true],
    ]);
    expect(signed('the utf-8')).toEqual([
      ['the', false],
      ['utf', false],
      ['8', true],
    ]);
    expect(signed('utf-8-sig')).toEqual([
      ['utf', false],
      ['8', true],
      ['sig', false],
    ]);
    expect(signed('two-factor')).toEqual([
      ['two', false],
      ['factor', false],
    ]);
    expect(signed('eng 1')).toEqual([
      ['eng', false],
      ['1', false],
    ]);
  });
});

describe('a last token joined by punctuation', () => {
  const compound = (query: string) => parseSearchQuery(query).compound?.text;

  it('is also kept whole, without the punctuation around it', () => {
    expect(compound('open Index.TS')).toBe('index.ts');
    expect(compound('(example.com),')).toBe('example.com');
    expect(compound('v2.5')).toBe('v2.5');
    expect(compound('src/app/main')).toBe('src/app/main');
    expect(parseSearchQuery('index.ts').terms.map((t) => t.text)).toEqual(['index', 'ts']);
  });

  it('is not one for plain words, hyphens, a trailing dot or an earlier token', () => {
    expect(compound('two-factor')).toBeUndefined();
    expect(compound('index.')).toBeUndefined();
    expect(compound('index.ts later')).toBeUndefined();
    expect(compound('"a.b"')).toBeUndefined();
  });
});
