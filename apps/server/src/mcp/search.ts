/**
 * `search_operations` (PLAN-061 S3, SPEC-061 §4.4): finds operations by plain-language words.
 *
 * **What it can find is decided before anything is ranked, counted or limited.** The caller passes
 * the operations this key may know about (`executor.operations(actor)`), and the index is built over
 * exactly those, so hidden operations can't change a score, a count or the order (AC-7). Indexes
 * are cached by the set of names they hold: a given kind of key shares one. The index holds only
 * registry definitions, never workspace data.
 *
 * Everything here is pure: no executor, no database, no clock.
 */
import { catalogEntry, type AnyOperation, type CatalogEntry } from '@surface/operations';
import MiniSearch from 'minisearch';

/** `search_operations` answers are at most this many UTF-8 bytes of JSON text (SPEC-061 §4.6). */
export const SEARCH_MAX_BYTES = 24 * 1024;

/** An empty query with a domain lists at most this many operations. */
export const BROWSE_LIMIT = 100;

export const DEFAULT_LIMIT = 5;
export const MAX_LIMIT = 10;
export const MAX_QUERY_LENGTH = 200;

export interface SearchArgs {
  readonly query: string;
  readonly domain?: string | undefined;
  readonly kind?: 'query' | 'mutation' | undefined;
  readonly limit: number;
}

/** One ranked entry (SPEC-061 §4.4). Output schemas are left out to save tokens. */
export interface SearchEntry {
  readonly name: string;
  readonly kind: 'query' | 'mutation';
  readonly summary: string;
  readonly description: string;
  readonly input: CatalogEntry['input'];
  readonly example?: unknown;
  readonly destructive: boolean;
  readonly deprecated?: { readonly since: string; readonly replacedBy: string };
}

export type SearchAnswer =
  | {
      readonly ok: true;
      readonly operations: readonly SearchEntry[];
      readonly omitted?: number;
      readonly hint?: string;
    }
  | { readonly ok: true; readonly operations: readonly BrowseEntry[]; readonly omitted?: number }
  | { readonly ok: true; readonly domains: readonly { domain: string; count: number }[] };

export interface BrowseEntry {
  readonly name: string;
  readonly kind: 'query' | 'mutation';
  readonly summary: string;
}

const NO_MATCH_HINT =
  'No operation matches. Try other words, or search with an empty query and a domain to list that domain’s operations.';

// ---------------------------------------------------------------------------------------------
// Text

/** `bulkUpdate` → `bulk Update`, `issue.get` → `issue get`: so each word is a term. */
function splitWords(text: string): string {
  return text.replace(/([\p{Ll}\p{Nd}])(\p{Lu})/gu, '$1 $2').replace(/[._/\-[\]]+/g, ' ');
}

const SPACE_OR_PUNCTUATION = /[\n\r\p{Z}\p{P}]+/u;

function tokenize(text: string): string[] {
  return splitWords(text)
    .split(SPACE_OR_PUNCTUATION)
    .filter((term) => term !== '');
}

/** Words that carry no meaning in a search, in the index and in the query alike. */
const STOP_WORDS: ReadonlySet<string> = new Set([
  'a',
  'an',
  'the',
  'to',
  'of',
  'for',
  'in',
  'on',
  'at',
  'by',
  'with',
  'and',
  'or',
  'is',
  'it',
  'this',
  'that',
  'from',
  'into',
  'i',
  'my',
  'can',
  'do',
  'how',
]);

/**
 * Lower-cases and cuts the endings that make "creating", "created" and "creates" different words.
 * It is crude on purpose: it only has to treat the same word the same way in the index and in the
 * query, and prefix and typo matching do the rest.
 */
export function normalizeTerm(raw: string): string | null {
  const term = raw.toLowerCase();
  if (term === '' || STOP_WORDS.has(term)) return null;
  let out = term;
  if (out.length > 5 && out.endsWith('ing')) out = out.slice(0, -3);
  else if (out.length > 4 && out.endsWith('ed')) out = out.slice(0, -2);
  else if (out.length > 4 && out.endsWith('ies')) out = `${out.slice(0, -3)}y`;
  else if (out.length > 3 && out.endsWith('s') && !out.endsWith('ss')) out = out.slice(0, -1);
  if (out.length > 3 && out.endsWith('e')) out = out.slice(0, -1);
  return out;
}

/**
 * Everyday words that mean what an operation's name says. They are added to a query, never
 * replace it, so an exact word still wins. They depend on the query alone, so they can't leak
 * anything about hidden operations.
 */
const SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  ticket: ['issue'],
  task: ['issue'],
  bug: ['issue'],
  make: ['create'],
  new: ['create'],
  add: ['create'],
  remove: ['delete'],
  erase: ['delete'],
  discard: ['delete'],
  change: ['update'],
  edit: ['update'],
  modify: ['update'],
  show: ['list', 'get'],
  display: ['list', 'get'],
  find: ['list'],
  see: ['get'],
  who: ['user'],
  people: ['user'],
  person: ['user'],
  member: ['user'],
  sprint: ['cycle'],
  tag: ['label'],
  emoji: ['reaction'],
  reply: ['comment'],
};

/** Phrases that mean one word (checked on the lower-cased query). */
const PHRASES: readonly (readonly [RegExp, string])[] = [
  [/\bhow far( along)?\b/, 'progress'],
  [/\bhow many\b/, 'count'],
  [/\border of\b/, 'reorder'],
  [/\bat once\b/, 'bulk'],
  [/\bin the trash\b/, 'deleted'],
];

export function expandQuery(query: string): string {
  const lower = query.toLowerCase();
  const extra: string[] = [];
  for (const [pattern, word] of PHRASES) if (pattern.test(lower)) extra.push(word);
  for (const term of tokenize(lower)) extra.push(...(SYNONYMS[term] ?? []));
  return extra.length === 0 ? query : `${query} ${extra.join(' ')}`;
}

// ---------------------------------------------------------------------------------------------
// The index

interface Doc {
  readonly id: string;
  readonly name: string;
  readonly keywords: string;
  readonly summary: string;
  readonly description: string;
  readonly fields: string;
  readonly kind: 'query' | 'mutation';
  readonly domain: string;
  readonly deprecated: boolean;
}

function docOf(def: AnyOperation): Doc {
  const entry = catalogEntry(def);
  const fields = Object.keys(entry.input)
    .map((path) => path.split('.').pop() ?? path)
    .join(' ');
  return {
    id: def.name,
    name: def.name,
    keywords: def.keywords.join(' '),
    summary: def.summary,
    description: def.description,
    fields,
    kind: def.kind,
    domain: def.domain,
    deprecated: def.deprecated !== undefined,
  };
}

function buildIndex(operations: readonly AnyOperation[]): MiniSearch<Doc> {
  const index = new MiniSearch<Doc>({
    fields: ['name', 'keywords', 'summary', 'description', 'fields'],
    storeFields: ['kind', 'domain', 'deprecated'],
    tokenize,
    processTerm: (term) => normalizeTerm(term),
  });
  index.addAll(operations.map(docOf));
  return index;
}

const BOOST = { name: 4, keywords: 3, summary: 2, description: 1, fields: 0.5 } as const;

/** How many different sets of visible operations keep an index. Few exist: one per kind of key. */
const CACHE_SIZE = 64;
const indexes = new Map<string, MiniSearch<Doc>>();

function indexFor(operations: readonly AnyOperation[]): MiniSearch<Doc> {
  // The key is the set itself, so the same set always gets the same index, and no other set can.
  const key = operations.map((op) => op.name).join('\n');
  const cached = indexes.get(key);
  if (cached !== undefined) {
    indexes.delete(key);
    indexes.set(key, cached);
    return cached;
  }
  const built = buildIndex(operations);
  indexes.set(key, built);
  const oldest = indexes.keys().next();
  if (indexes.size > CACHE_SIZE && oldest.done !== true) indexes.delete(oldest.value);
  return built;
}

// ---------------------------------------------------------------------------------------------
// Searching

/**
 * A small correction on the text score: an operation whose name holds every word of the query
 * ("create an issue" → `issue.create`) beats one whose name holds extra words (`issue.bulkCreate`).
 * It only depends on the name and the query, so hidden operations can't affect it.
 */
function nameFit(name: string, terms: readonly string[]): number {
  if (terms.length === 0) return 1;
  const words = tokenize(name).flatMap((word) => normalizeTerm(word) ?? []);
  const covered = terms.filter((term) => words.some((word) => word.startsWith(term))).length;
  const extra = words.filter((word) => !terms.some((term) => word.startsWith(term))).length;
  return (1 + 0.5 * (covered / terms.length)) / (1 + 0.05 * extra);
}

function byteLength(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

function entryOf(def: AnyOperation): SearchEntry {
  const entry = catalogEntry(def);
  const example = def.examples[0];
  return {
    name: def.name,
    kind: def.kind,
    summary: def.summary,
    description: def.description,
    input: entry.input,
    ...(example === undefined ? {} : { example }),
    destructive: def.destructive,
    ...(def.deprecated === undefined ? {} : { deprecated: def.deprecated }),
  };
}

/**
 * Keeps the best entries that fit `maxBytes` of JSON text, in order, and counts the rest. The
 * first entry always stays: an entry is under 8 KB (a unit test keeps it so).
 */
function fitting<T>(
  entries: readonly T[],
  wrap: (kept: readonly T[], omitted: number) => unknown,
  maxBytes: number,
): { kept: readonly T[]; omitted: number } {
  let kept = entries;
  while (kept.length > 1 && byteLength(wrap(kept, entries.length - kept.length)) > maxBytes) {
    kept = kept.slice(0, -1);
  }
  return { kept, omitted: entries.length - kept.length };
}

/**
 * Searches `visible`, the operations this caller may know about. Domain and kind narrow the
 * answer **after** the index is built on the visible set, so they can't change a score either.
 */
export function searchOperations(
  visible: readonly AnyOperation[],
  args: SearchArgs,
  { maxBytes = SEARCH_MAX_BYTES }: { maxBytes?: number } = {},
): SearchAnswer {
  const matches = (def: AnyOperation) =>
    (args.domain === undefined || def.domain === args.domain) &&
    (args.kind === undefined || def.kind === args.kind);

  // An empty query browses (SPEC-061 §4.4). Text that is only punctuation is not empty: it finds nothing.
  if (args.query.trim() === '') return browse(visible, args, matches, maxBytes);

  const index = indexFor(visible);
  const results = index.search(expandQuery(args.query), {
    boost: BOOST,
    prefix: true,
    fuzzy: 0.2,
    combineWith: 'OR',
    filter: (result) =>
      (args.domain === undefined || result['domain'] === args.domain) &&
      (args.kind === undefined || result['kind'] === args.kind),
  });
  const byName = new Map(visible.map((def) => [def.name, def]));
  const terms = tokenize(args.query).flatMap((term) => normalizeTerm(term) ?? []);
  const ranked = results
    .map((result) => {
      const name = String(result.id);
      // A deprecated operation can be found, but ranks below its replacement (E12).
      const base = result.score * (result['deprecated'] === true ? 0.5 : 1);
      return { name, score: Math.round(base * nameFit(name, terms) * 1e6) / 1e6 };
    })
    // Ties are broken by name, so the order never changes between runs.
    .sort((a, b) => b.score - a.score || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .slice(0, args.limit)
    .flatMap(({ name }) => {
      const def = byName.get(name);
      return def === undefined ? [] : [entryOf(def)];
    });

  if (ranked.length === 0) return { ok: true, operations: [], hint: NO_MATCH_HINT };
  const { kept, omitted } = fitting(
    ranked,
    (operations, left) => ({ ok: true, operations, ...(left > 0 ? { omitted: left } : {}) }),
    maxBytes,
  );
  return { ok: true, operations: kept, ...(omitted > 0 ? { omitted } : {}) };
}

function browse(
  visible: readonly AnyOperation[],
  args: SearchArgs,
  matches: (def: AnyOperation) => boolean,
  maxBytes: number,
): SearchAnswer {
  const found = visible.filter(matches);
  if (args.domain === undefined) {
    const counts = new Map<string, number>();
    for (const def of found) counts.set(def.domain, (counts.get(def.domain) ?? 0) + 1);
    const domains = [...counts]
      .map(([domain, count]) => ({ domain, count }))
      .sort((a, b) => (a.domain < b.domain ? -1 : a.domain > b.domain ? 1 : 0));
    return { ok: true, domains };
  }
  const sorted = found
    .map((def): BrowseEntry => ({ name: def.name, kind: def.kind, summary: def.summary }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  // Operations past the cap of 100 are counted in `omitted`, like those cut for size.
  const beyondCap = Math.max(0, sorted.length - BROWSE_LIMIT);
  const { kept, omitted } = fitting(
    sorted.slice(0, BROWSE_LIMIT),
    (operations, left) => ({
      ok: true,
      operations,
      ...(left + beyondCap > 0 ? { omitted: left + beyondCap } : {}),
    }),
    maxBytes,
  );
  const total = omitted + beyondCap;
  return { ok: true, operations: kept, ...(total > 0 ? { omitted: total } : {}) };
}

/** Test seam: forgets every cached index. */
export function clearSearchIndexes(): void {
  indexes.clear();
}
