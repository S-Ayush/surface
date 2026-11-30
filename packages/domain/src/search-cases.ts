// SPEC-023 §3.3, D29, D34 (PLAN-023 S5): the shared case table for the identifier and NFC rules.
// Data only, so the device (S12's `search-index.test.ts`) and the server (S7's
// `issue-search.int.test.ts`) answer the same cases. A case matches an issue when every term of the
// query is in the issue's title or identifier (D29); `expected` lists the ids that match, in
// any order. Stemming and typo leniency are not in these cases: they differ between the two sides.

export interface SearchCaseIssue {
  readonly id: string;
  /** `ENG-12`. */
  readonly identifier: string;
  readonly title: string;
}

export interface SearchCase {
  readonly name: string;
  readonly query: string;
  readonly issues: readonly SearchCaseIssue[];
  /** Ids of the issues that match. */
  readonly expected: readonly string[];
  /** How many distinct identifiers `parseSearchQuery(query)` finds, where the case states it. */
  readonly identifierCount?: number;
}

/** ENG-12 is titled "Blocks ENG-13" (SPEC-023 §3.3: the identifier counts as title). */
export const SEARCH_CASE_ISSUES: readonly SearchCaseIssue[] = [
  { id: 'a', identifier: 'ENG-12', title: 'Blocks ENG-13' },
  { id: 'b', identifier: 'ENG-13', title: 'Login redirect fails' },
  { id: 'c', identifier: 'ENG-14', title: 'Unrelated work' },
  { id: 'd', identifier: 'ENG-1', title: 'First issue' },
  { id: 'e', identifier: 'WEB-5', title: 'Plan for ENG-12 and more' },
  { id: 'f', identifier: 'ENG-30', title: 'Why ENG-12 blocks release' },
];

const base = SEARCH_CASE_ISSUES;

/** Identifiers `AB-1`, `AB-2`, ... as many as fit in the 200-character limit. */
const MANY: readonly string[] = (() => {
  const out: string[] = [];
  let length = 0;
  for (let n = 1; ; n += 1) {
    const token = `ab-${n}`;
    const next = length + (out.length === 0 ? 0 : 1) + token.length;
    if (next > 200) return out;
    out.push(token);
    length = next;
  }
})();

const SEVEN = MANY.filter((_, index) => index !== 6);

const EIGHT = ['aa-1', 'bb-2', 'cc-3', 'dd-4', 'ee-5', 'ff-6', 'gg-7', 'hh-8'];

/** "Café menu" saved and typed in each Unicode form (D34): all four combinations match. */
const NFC_TITLE = 'Caf\u00e9 menu';
const NFD_TITLE = 'Cafe\u0301 menu';
const NFC_QUERY = 'caf\u00e9';
const NFD_QUERY = 'cafe\u0301';

export const SEARCH_CASES: readonly SearchCase[] = [
  {
    name: 'two identifiers, one in the title',
    query: 'ENG-12 ENG-13',
    issues: base,
    expected: ['a'],
    identifierCount: 2,
  },
  {
    name: 'the same two, reversed',
    query: 'ENG-13 ENG-12',
    issues: base,
    expected: ['a'],
    identifierCount: 2,
  },
  {
    name: 'the second identifier is nowhere',
    query: 'ENG-12 ENG-14',
    issues: base,
    expected: [],
    identifierCount: 2,
  },
  {
    name: 'identifier and a word of the title',
    query: 'eng-12 blocks',
    issues: base,
    expected: ['a', 'f'],
    identifierCount: 1,
  },
  {
    name: 'a title identifier and a word',
    query: 'eng-13 blocks',
    issues: base,
    expected: ['a'],
    identifierCount: 1,
  },
  {
    name: 'identifier and a stop word',
    query: 'eng-12 the',
    issues: base,
    expected: ['a', 'e', 'f'],
    identifierCount: 1,
  },
  {
    name: 'a stop word alone matches nothing',
    query: 'the',
    issues: base,
    expected: [],
    identifierCount: 0,
  },
  {
    name: 'a repeated identifier is one',
    query: 'eng-12 ENG-12',
    issues: base,
    expected: ['a', 'e', 'f'],
    identifierCount: 1,
  },
  {
    name: 'the half-typed identifier',
    query: 'eng-1',
    issues: base,
    expected: ['a', 'd', 'e', 'f'],
    identifierCount: 1,
  },
  {
    name: 'a quoted identifier',
    query: '"eng-12"',
    issues: base,
    expected: ['a', 'e', 'f'],
    identifierCount: 1,
  },
  {
    name: 'a quoted longer phrase is plain text',
    query: '"eng-12 blocks"',
    issues: base,
    expected: ['f'],
    identifierCount: 0,
  },
  {
    name: 'a number above the integer range is a word',
    query: 'eng-2147483648',
    issues: base,
    expected: [],
    identifierCount: 0,
  },
  {
    name: 'the matching identifier is the sixth of eight',
    query: EIGHT.join(' '),
    issues: [
      { id: 'six', identifier: 'FF-6', title: 'aa-1 bb-2 cc-3 dd-4 ee-5 gg-7 hh-8' },
      { id: 'other', identifier: 'ZZ-1', title: 'aa-1 bb-2' },
    ],
    expected: ['six'],
    identifierCount: 8,
  },
  {
    name: 'as many distinct identifiers as 200 characters allow',
    query: MANY.join(' '),
    issues: [
      { id: 'seventh', identifier: 'AB-7', title: SEVEN.join(' ') },
      { id: 'short', identifier: 'ZZ-1', title: 'ab-1 ab-2' },
    ],
    expected: ['seventh'],
    identifierCount: MANY.length,
  },
  ...[
    ['NFC title, NFC query', NFC_TITLE, NFC_QUERY],
    ['NFC title, NFD query', NFC_TITLE, NFD_QUERY],
    ['NFD title, NFC query', NFD_TITLE, NFC_QUERY],
    ['NFD title, NFD query', NFD_TITLE, NFD_QUERY],
  ].map(([name, title, query]): SearchCase => ({
    name: `${name ?? ''}`,
    query: query ?? '',
    issues: [{ id: 'cafe', identifier: 'WEB-1', title: title ?? '' }],
    expected: ['cafe'],
  })),
];
