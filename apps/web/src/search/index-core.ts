// The client search index (SPEC-023 §4.1): MiniSearch per kind, and the matching rules the device
// shares with the server (§3.3): every term must match (AND), only the last word as a prefix, typos
// by `search-typo-rule.ts`, stop words dropped, NFC text with its marks kept, and an identifier in
// the query tried as the issue's own. Pure: no worker, DOM or store types.
import {
  allowedEdits,
  compareSearchByTime,
  compareSearchHits,
  normalizeWithMap,
  parseSearchQuery,
  searchBucket,
  SEARCH_TIERS,
  termsWithout,
  type SearchHit,
  type SearchQuery,
  type SearchTerm,
} from '@surface/domain';
import MiniSearch, { type Query } from 'minisearch';
import {
  SEARCH_KINDS,
  type SearchDoc,
  type SearchKind,
  type SearchMatch,
  type SearchOptions,
  type SearchResult,
} from './types.js';

/** A word is letters and digits with their combining marks (D34), as `parseSearchQuery` reads it. */
const WORD = /(?:[\p{L}\p{N}]\p{M}*)+/gu;

/** The English stop words Postgres drops (the common ones), so both sides ignore the same words. */
const STOP_WORDS = new Set(
  (
    'a about above after again all am an and any are as at be because been before being below ' +
    'between both but by can did do does doing down during each few for from further had has have ' +
    'having he her here hers him his how i if in into is it its itself just me more most my no nor ' +
    'not now of off on once only or other our out over own same she should so some such than that ' +
    'the their them then there these they this those through to too under until up very was we ' +
    'were what when where which while who whom why will with you your'
  ).split(' '),
);

const fold = (text: string): string => text.normalize('NFC').toLowerCase();
const wordsOf = (text: string): string[] => fold(text).match(WORD) ?? [];

type IssueDoc = Extract<SearchDoc, { kind: 'issue' }>;

/** The text of a doc that is matched. An issue's identifier is matched apart (§3.3). */
const textOf = (doc: SearchDoc): string =>
  doc.kind === 'issue' ? doc.title : `${doc.name} ${doc.extra}`;
const shownText = (doc: SearchDoc): string => (doc.kind === 'issue' ? doc.title : doc.name);

interface Indexed {
  readonly id: string;
  readonly text: string;
}

interface Table {
  readonly mini: MiniSearch<Indexed>;
  readonly docs: Map<string, SearchDoc>;
}

const table = (): Table => ({
  mini: new MiniSearch<Indexed>({
    fields: ['text'],
    tokenize: wordsOf,
    processTerm: (term) => term,
  }),
  docs: new Map(),
});

/** The terms a row must match: stop words are not asked for, a phrase always is. */
function counted(terms: readonly SearchTerm[]): SearchTerm[] {
  return terms.filter((term) => term.kind === 'phrase' || !STOP_WORDS.has(fold(term.text)));
}

const isStop = (term: SearchTerm): boolean =>
  term.kind !== 'phrase' && STOP_WORDS.has(fold(term.text));

/** One MiniSearch query for all the terms, or null when nothing can match. */
function miniQuery(terms: readonly SearchTerm[]): Query | null {
  const queries: Query[] = [];
  for (const term of terms) {
    for (const word of wordsOf(term.text)) {
      const phrase = term.kind === 'phrase';
      const edits = phrase ? 0 : allowedEdits(word);
      queries.push({
        queries: [word],
        prefix: term.kind === 'prefix',
        fuzzy: edits === 0 ? false : edits,
      });
    }
  }
  return queries.length === 0 ? null : { combineWith: 'AND', queries };
}

/** A quoted phrase must appear as it is written. */
const hasPhrases = (doc: SearchDoc, terms: readonly SearchTerm[]): boolean => {
  const text = fold(textOf(doc));
  return terms.every((term) => term.kind !== 'phrase' || text.includes(fold(term.text)));
};

/** Where the query's words are in `text`, as offsets into the saved text (D34). */
export function highlightRanges(
  text: string,
  terms: readonly SearchTerm[],
  matched: ReadonlySet<string>,
): [number, number][] {
  const map = normalizeWithMap(text);
  const prefixes = terms.filter((t) => t.kind === 'prefix').map((t) => fold(t.text));
  const phrases = terms.filter((t) => t.kind === 'phrase').map((t) => fold(t.text));
  const ranges: [number, number][] = [];
  const add = (start: number, end: number) => {
    ranges.push([map.toOriginal(start, 'start'), map.toOriginal(end, 'end')]);
  };
  for (const found of map.text.matchAll(WORD)) {
    const word = found[0].toLowerCase();
    const prefix = prefixes.find((p) => word.startsWith(p));
    if (prefix !== undefined) add(found.index, found.index + prefix.length);
    else if (matched.has(word)) add(found.index, found.index + found[0].length);
  }
  const lower = map.text.toLowerCase();
  if (lower.length === map.text.length) {
    for (const phrase of phrases) {
      const at = lower.indexOf(phrase);
      if (at >= 0) add(at, at + phrase.length);
    }
  }
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: [number, number][] = [];
  for (const [start, end] of ranges) {
    const last = merged.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

interface Found {
  readonly score: number;
  readonly terms: Set<string>;
}

export class SearchIndex {
  readonly #tables: Readonly<Record<SearchKind, Table>> = {
    issue: table(),
    project: table(),
    user: table(),
    team: table(),
    label: table(),
    view: table(),
  };
  /** `ENG-42` to issue id, for identifiers in a query. */
  readonly #identifiers = new Map<string, string>();

  upsert(doc: SearchDoc): void {
    this.remove(doc.kind, doc.id);
    const { mini, docs } = this.#tables[doc.kind];
    docs.set(doc.id, doc);
    mini.add({ id: doc.id, text: textOf(doc) });
    if (doc.kind === 'issue' && doc.identifier !== '') {
      this.#identifiers.set(doc.identifier.toUpperCase(), doc.id);
    }
  }

  /** At once and for good: the row's text is not kept until a vacuum (rule 4). */
  remove(kind: SearchKind, id: string): void {
    const { mini, docs } = this.#tables[kind];
    const doc = docs.get(id);
    if (doc === undefined) return;
    docs.delete(id);
    mini.remove({ id, text: textOf(doc) });
    if (doc.kind === 'issue' && this.#identifiers.get(doc.identifier.toUpperCase()) === id) {
      this.#identifiers.delete(doc.identifier.toUpperCase());
    }
  }

  ids(kind: SearchKind): string[] {
    return [...this.#tables[kind].docs.keys()];
  }

  search(text: string, options: SearchOptions): SearchResult {
    const parse = parseSearchQuery(text);
    const matches: Record<SearchKind, SearchMatch[]> = {
      issue: [],
      project: [],
      user: [],
      team: [],
      label: [],
      view: [],
    };
    let issueTotal = 0;
    for (const kind of SEARCH_KINDS) {
      const limit = options.limits[kind];
      if (limit === undefined) continue;
      if (kind === 'issue') {
        const found = this.#issues(parse, options);
        issueTotal = found.length;
        matches.issue = found.slice(0, limit);
      } else {
        matches[kind] = this.#entities(kind, parse, limit);
      }
    }
    return { matches, issueTotal };
  }

  /**
   * Common words are left out, except where they are all there is, and the word being typed still
   * narrows as a prefix when something starts with it: "on" finds "onboarding" (§4.1).
   */
  #find(
    kind: SearchKind,
    all: readonly SearchTerm[],
  ): { found: Map<string, Found>; terms: readonly SearchTerm[] } {
    const terms = counted(all);
    if (terms.length === 0) return { found: this.#match(kind, all), terms: all };
    const typing = all.find((term) => term.kind === 'prefix' && isStop(term));
    if (typing !== undefined) {
      const narrowed = [...terms, typing];
      const found = this.#match(kind, narrowed);
      if (found.size > 0) return { found, terms: narrowed };
    }
    return { found: this.#match(kind, terms), terms };
  }

  #match(kind: SearchKind, terms: readonly SearchTerm[]): Map<string, Found> {
    const out = new Map<string, Found>();
    const query = miniQuery(terms);
    if (query === null) return out;
    const { mini, docs } = this.#tables[kind];
    for (const result of mini.search(query)) {
      const doc = docs.get(String(result.id));
      if (doc === undefined || !hasPhrases(doc, terms)) continue;
      out.set(doc.id, { score: result.score, terms: new Set(result.terms) });
    }
    return out;
  }

  #entities(kind: SearchKind, parse: SearchQuery, limit: number): SearchMatch[] {
    const { found: matched, terms } = this.#find(kind, parse.terms);
    const { docs } = this.#tables[kind];
    const name = (id: string) => {
      const doc = docs.get(id);
      return doc === undefined ? '' : shownText(doc);
    };
    return [...matched]
      .sort((a, b) => b[1].score - a[1].score || name(a[0]).localeCompare(name(b[0]), 'en'))
      .slice(0, limit)
      .map(([id, found]) => ({ id, ranges: highlightRanges(name(id), terms, found.terms) }));
  }

  #issues(parse: SearchQuery, options: SearchOptions): SearchMatch[] {
    const { found, terms } = this.#find('issue', parse.terms);
    const exact = new Set<string>();
    // Each identifier in the query may be the issue's own; the other words must be in its title.
    for (const identifier of parse.identifiers) {
      const id = this.#identifiers.get(`${identifier.key}-${String(identifier.number)}`);
      if (id === undefined) continue;
      const rest = counted(termsWithout(parse, identifier));
      if (rest.length === 0) {
        if (!found.has(id)) found.set(id, { score: 0, terms: new Set() });
      } else {
        const others = this.#match('issue', rest).get(id);
        if (others === undefined) continue;
        if (!found.has(id)) found.set(id, others);
      }
      if (rest.length === 0) exact.add(id);
    }
    const docs = this.#tables.issue.docs;
    const hits: { hit: SearchHit; doc: IssueDoc; terms: Set<string> }[] = [];
    for (const [id, match] of found) {
      const doc = docs.get(id);
      if (doc?.kind !== 'issue') continue;
      if (doc.archived && options.includeArchived === false) continue;
      hits.push({
        doc,
        terms: match.terms,
        hit: {
          id,
          exactIdentifier: exact.has(id),
          bucket: searchBucket(doc),
          tier: SEARCH_TIERS.title,
          score: match.score,
          updatedAt: doc.updatedAt,
        },
      });
    }
    const order = options.order ?? 'relevance';
    hits.sort((a, b) =>
      order === 'relevance'
        ? compareSearchHits(a.hit, b.hit)
        : compareSearchByTime(
            { id: a.doc.id, time: a.doc[order] },
            { id: b.doc.id, time: b.doc[order] },
          ),
    );
    return hits.map(({ doc, terms: matched }) => ({
      id: doc.id,
      ranges: highlightRanges(doc.title, terms, matched),
    }));
  }
}
