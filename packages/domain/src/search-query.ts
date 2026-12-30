// SPEC-023 §3.3 and §4.3 (PLAN-023 S5): the pure search-query functions that the device and the
// server share. Nothing here reads a database or a search library.

/** SPEC-023 §3.3: the query field stops at 200 characters (counted before NFC, D34). */
export const SEARCH_QUERY_MAX_LENGTH = 200;

/** `issues.number` is a Postgres `integer`, so a larger number is a word, never an identifier. */
export const MAX_ISSUE_NUMBER = 2_147_483_647;

export interface SearchTerm {
  readonly kind: 'word' | 'prefix' | 'phrase';
  readonly text: string;
  /** Index of the query token (a whitespace-separated word or a quoted phrase) it came from. */
  readonly token: number;
  /**
   * Digits of the last token written after a hyphen (`ENG-1`, `utf-8`). Postgres stores those as a
   * signed integer (`-1`), so the server matches the term with and without the sign.
   */
  readonly signed?: true;
}

export interface SearchIdentifier {
  /** Upper case, as team keys are. */
  readonly key: string;
  readonly number: number;
  /** Every token index that carries this identifier, so `eng-12 ENG-12` is one identifier. */
  readonly tokens: readonly number[];
}

export interface SearchQuery {
  readonly words: readonly string[];
  readonly phrases: readonly string[];
  readonly prefix?: string;
  readonly terms: readonly SearchTerm[];
  /**
   * The last token when a dot, slash or the like joins its parts (`index.ts`, `v2.5`). Postgres
   * may hold it as one lexeme, so the server matches the parts or the whole, as a prefix.
   */
  readonly compound?: { readonly token: number; readonly text: string };
  readonly identifiers: readonly SearchIdentifier[];
}

/** A word is `[\p{L}\p{N}]\p{M}*` repeated; a mark with no letter or digit before it separates (D34). */
const WORD_RUN = /(?:[\p{L}\p{N}]\p{M}*)+/gu;
const WORD_CHAR = /[\p{L}\p{N}]/gu;
const IDENTIFIER = /^([A-Za-z]{2,5})-?([1-9][0-9]*)$/;

/** NUL and unpaired surrogates: Postgres can't store them and the driver would change them. */
const UNBINDABLE = /[\0\p{Cs}]/gu;

/** Punctuation around a token, and what joins its parts into one (a hyphen's parts are stored). */
const EDGES = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}\p{M}]+$/gu;
const JOINER = /[^\p{L}\p{N}\p{M}\s-]/u;

/** Cleaning, always first (D34): limit, NFC, NUL and lone surrogates to spaces, trim. */
function cleanQuery(text: string): string {
  // Read only the first 200 code points (a lone surrogate counts as one), never the whole input.
  let limited = '';
  let count = 0;
  for (const point of text) {
    if (count === SEARCH_QUERY_MAX_LENGTH) break;
    limited += point;
    count += 1;
  }
  return limited.normalize('NFC').replace(UNBINDABLE, ' ').trim();
}

/** `ENG-123`, `eng-123` and `eng123` give `{key, number}`; anything else is `null` (E9). */
export function parseIdentifierQuery(text: string): { key: string; number: number } | null {
  const match = IDENTIFIER.exec(text.normalize('NFC').trim());
  if (match === null) return null;
  const [, key, digits] = match;
  if (key === undefined || digits === undefined) return null;
  const number = Number(digits);
  if (number > MAX_ISSUE_NUMBER) return null;
  return { key: key.toUpperCase(), number };
}

interface RawToken {
  readonly text: string;
  readonly quoted: boolean;
}

/** Whitespace tokens and quoted phrases. An unclosed quote runs to the end (E7). */
function tokenize(cleaned: string): RawToken[] {
  const tokens: RawToken[] = [];
  let current = '';
  const flush = (): void => {
    if (current !== '') tokens.push({ text: current, quoted: false });
    current = '';
  };
  let i = 0;
  while (i < cleaned.length) {
    const ch = cleaned.charAt(i);
    if (ch === '"') {
      flush();
      const close = cleaned.indexOf('"', i + 1);
      const end = close === -1 ? cleaned.length : close;
      const phrase = cleaned.slice(i + 1, end).trim();
      if (phrase !== '') tokens.push({ text: phrase, quoted: true });
      i = end + 1;
    } else if (/\s/u.test(ch)) {
      flush();
      i += 1;
    } else {
      current += ch;
      i += 1;
    }
  }
  flush();
  return tokens;
}

/** SPEC-023 §4.3. Never throws. */
export function parseSearchQuery(text: string): SearchQuery {
  const tokens = tokenize(cleanQuery(text));
  let lastUnquoted = -1;
  tokens.forEach((token, index) => {
    if (!token.quoted) lastUnquoted = index;
  });

  const words: string[] = [];
  const phrases: string[] = [];
  const terms: SearchTerm[] = [];
  let prefix: string | undefined;
  let compound: SearchQuery['compound'];
  const found = new Map<string, { key: string; number: number; tokens: number[] }>();

  tokens.forEach((token, index) => {
    const identifier = parseIdentifierQuery(token.text);
    if (identifier !== null) {
      const id = `${identifier.key}-${identifier.number}`;
      const entry = found.get(id);
      if (entry === undefined) found.set(id, { ...identifier, tokens: [index] });
      else entry.tokens.push(index);
    }
    if (token.quoted) {
      phrases.push(token.text);
      terms.push({ kind: 'phrase', text: token.text, token: index });
    } else if (index !== lastUnquoted) {
      words.push(token.text);
      terms.push({ kind: 'word', text: token.text, token: index });
    } else {
      const whole = token.text.replace(EDGES, '');
      if (JOINER.test(whole)) compound = { token: index, text: whole.toLowerCase() };
      const runs = [...token.text.matchAll(WORD_RUN)];
      const last = runs.pop();
      const sign = (run: RegExpExecArray): { signed?: true } =>
        token.text.charAt(run.index - 1) === '-' && /^[0-9]+$/.test(run[0]) ? { signed: true } : {};
      for (const run of runs) {
        words.push(run[0]);
        terms.push({ kind: 'word', text: run[0], token: index, ...sign(run) });
      }
      if (last !== undefined) {
        prefix = last[0].toLowerCase();
        terms.push({ kind: 'prefix', text: prefix, token: index, ...sign(last) });
      }
    }
  });

  return {
    words,
    phrases,
    ...(prefix === undefined ? {} : { prefix }),
    terms,
    ...(compound === undefined ? {} : { compound }),
    identifiers: [...found.values()],
  };
}

/** "The other terms" of a query once one identifier is taken out (§3.3, D29). */
export function termsWithout(parse: SearchQuery, identifier: SearchIdentifier): SearchTerm[] {
  return parse.terms.filter((term) => !identifier.tokens.includes(term.token));
}

/**
 * Letters and digits only (marks don't count) of the NFC word, before lowercasing, so "İstanbul"
 * keeps its length (D30, D34).
 */
export function searchWordLength(word: string): number {
  return (word.normalize('NFC').match(WORD_CHAR) ?? []).length;
}

export interface NormalizedWithMap {
  /** The NFC form of the input. */
  readonly text: string;
  /**
   * Maps an offset in `text` to an offset in the original. A start of a range lands on the start
   * of the original characters it covers, an end on their end, so a range never cuts a character
   * that was composed or decomposed (D34).
   */
  readonly toOriginal: (offset: number, edge?: 'start' | 'end') => number;
}

interface Segment {
  readonly normalizedStart: number;
  readonly originalStart: number;
  readonly originalLength: number;
  /** Same text on both sides: offsets inside it map one to one. */
  readonly same: boolean;
}

/** Splits into a base character with its marks, then merges pieces that NFC would join. */
function segments(text: string): Segment[] {
  const chunks = text.match(/[^\p{M}]\p{M}*|\p{M}+/gu) ?? [];
  const out: Segment[] = [];
  let normalizedStart = 0;
  let originalStart = 0;
  let current = '';
  let currentNormalized = '';
  const flush = (): void => {
    if (current === '') return;
    out.push({
      normalizedStart,
      originalStart,
      originalLength: current.length,
      same: current === currentNormalized,
    });
    normalizedStart += currentNormalized.length;
    originalStart += current.length;
    current = '';
    currentNormalized = '';
  };
  for (const chunk of chunks) {
    const chunkNormalized = chunk.normalize('NFC');
    if (
      current !== '' &&
      (current + chunk).normalize('NFC') !== currentNormalized + chunkNormalized
    ) {
      current += chunk;
      currentNormalized = current.normalize('NFC');
    } else {
      flush();
      current = chunk;
      currentNormalized = chunkNormalized;
    }
  }
  flush();
  return out;
}

/** SPEC-023 §4.3, D34: highlight ranges computed on NFC text point at the text as saved. */
export function normalizeWithMap(text: string): NormalizedWithMap {
  const parts = segments(text);
  const normalized = text.normalize('NFC');
  const toOriginal = (offset: number, edge: 'start' | 'end' = 'start'): number => {
    if (offset <= 0) return 0;
    if (offset >= normalized.length) return text.length;
    let low = 0;
    let high = parts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      const part = parts[mid];
      if (part !== undefined && part.normalizedStart <= offset) low = mid;
      else high = mid - 1;
    }
    const part = parts[low];
    if (part === undefined) return text.length;
    const inside = offset - part.normalizedStart;
    if (part.same) return part.originalStart + inside;
    if (inside === 0) return part.originalStart;
    return edge === 'start' ? part.originalStart : part.originalStart + part.originalLength;
  };
  return { text: normalized, toOriginal };
}
