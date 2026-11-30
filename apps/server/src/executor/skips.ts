/**
 * The skip channel (SPEC-022 §6.2 item 4, SPEC-003 §6): a handler of an operation that declares
 * `skips` reports each input element it leaves out with `ctx.skips.add(index, error, path?)`.
 * The executor reads the list once, checks and bounds it here, and uses that one list for both
 * the API answer and the sync result.
 *
 * Nothing here logs or puts a message or reference into an error: a skip can describe a row the
 * caller must not learn about, and an `INTERNAL` fault reports counts only.
 */
import type { OperationSkips } from '@surface/operations';
import type { ErrorCode, SurfaceError } from './errors.js';

/** A path segment is a field name or an array index, relative to the input element. */
export type SkipPathSegment = string | number;

/** What a handler reported, before checking. */
export interface RawSkip {
  readonly index: number;
  readonly code: ErrorCode;
  readonly message: string;
  readonly path?: readonly SkipPathSegment[];
}

/** A checked and bounded entry: what the sync result stores (no reference, no id). */
export interface SkipEntry {
  readonly index: number;
  readonly code: string;
  readonly message: string;
  readonly path?: SkipPathSegment[];
}

/** An API entry: the entry plus the issue reference as it was sent. */
export interface ApiSkipEntry extends SkipEntry {
  readonly issue: string;
}

/** `ctx.skips`. A new one per attempt: a retried transaction never inherits a rolled-back skip. */
export interface SkipChannel {
  add(index: number, error: SurfaceError, path?: readonly SkipPathSegment[]): void;
  list(): readonly RawSkip[];
}

export function createSkipChannel(): SkipChannel {
  const skips: RawSkip[] = [];
  return {
    add: (index, error, path) =>
      void skips.push({
        index,
        code: error.code,
        message: error.message,
        ...(path === undefined ? {} : { path: [...path] }),
      }),
    list: () => [...skips],
  };
}

export const MAX_SKIPS = 250;
export const MAX_SKIP_MESSAGE_BYTES = 240;
export const MAX_SKIP_PATH_SEGMENTS = 6;
export const MAX_SKIP_PATH_SEGMENT_BYTES = 32;

const encoder = new TextEncoder();
const ELLIPSIS = '…';
const NUL = String.fromCharCode(0);
const REPLACEMENT = '�';

/** Text `jsonb` stores: U+0000 becomes U+FFFD (`toWellFormed()` keeps it) and no lone surrogate. */
export function wellFormedText(text: string): string {
  // `\p{Surrogate}` with the `u` flag matches only a lone surrogate, as `toWellFormed()` does
  // (the project's TS lib predates it).
  return text.replaceAll(NUL, REPLACEMENT).replace(/\p{Surrogate}/gu, REPLACEMENT);
}

function utf8Length(char: string): number {
  const cp = char.codePointAt(0) ?? 0;
  if (cp < 0x80) return 1;
  if (cp < 0x800) return 2;
  return cp < 0x10000 ? 3 : 4;
}

/**
 * `wellFormedText`, cut at a code point boundary to at most `maxBytes` UTF-8 bytes, the "…"
 * included when it cuts. Echoed `issue` references don't go through this: they stay as sent.
 */
export function storableText(text: string, maxBytes = MAX_SKIP_MESSAGE_BYTES): string {
  const clean = wellFormedText(text);
  if (encoder.encode(clean).length <= maxBytes) return clean;
  const budget = maxBytes - utf8Length(ELLIPSIS);
  let kept = '';
  let bytes = 0;
  for (const char of clean) {
    const next = bytes + utf8Length(char);
    if (next > budget) break;
    kept += char;
    bytes = next;
  }
  return kept + ELLIPSIS;
}

/** A fault of the handler or the executor, never of the caller: it ends as `INTERNAL`. */
function fault(opName: string, what: string): Error {
  return new Error(`${opName} reported a skip list that is not valid: ${what}`);
}

/**
 * Checks the list (each `index` in range and named once; a path of at most 6 segments, each a
 * field name or a non-negative integer, at most 32 bytes) and bounds it (at most 250 entries,
 * messages through `storableText`). Throws a plain `Error` (`INTERNAL`) for a bad list.
 */
export function checkSkips(
  opName: string,
  skips: OperationSkips,
  input: unknown,
  list: readonly RawSkip[],
): SkipEntry[] {
  const elements: unknown =
    typeof input === 'object' && input !== null ? Reflect.get(input, skips.inputKey) : undefined;
  if (!Array.isArray(elements)) throw fault(opName, `input.${skips.inputKey} is not an array`);
  const seen = new Set<number>();
  const checked: SkipEntry[] = [];
  for (const skip of list) {
    const { index, path } = skip;
    if (!Number.isInteger(index) || index < 0 || index >= elements.length) {
      throw fault(opName, 'an index is outside the input array');
    }
    if (seen.has(index)) throw fault(opName, 'an index is named twice');
    seen.add(index);
    if (path !== undefined) {
      if (path.length > MAX_SKIP_PATH_SEGMENTS) throw fault(opName, 'a path is too long');
      for (const segment of path) {
        const valid =
          typeof segment === 'number'
            ? Number.isInteger(segment) && segment >= 0
            : segment !== '' && encoder.encode(segment).length <= MAX_SKIP_PATH_SEGMENT_BYTES;
        if (!valid) throw fault(opName, 'a path segment is not a field name or an index');
      }
    }
    checked.push({
      index,
      code: skip.code,
      message: storableText(skip.message),
      ...(path === undefined ? {} : { path: [...path] }),
    });
  }
  return checked.slice(0, MAX_SKIPS);
}

/**
 * The API form: each entry gets the issue reference as it was sent, from the input element at
 * its `index` (the element itself for `issues`, its `issue` field for `updates`).
 */
export function withIssueRefs(
  opName: string,
  skips: OperationSkips,
  input: unknown,
  entries: readonly SkipEntry[],
): ApiSkipEntry[] {
  const elements: unknown =
    typeof input === 'object' && input !== null ? Reflect.get(input, skips.inputKey) : undefined;
  if (!Array.isArray(elements)) throw fault(opName, `input.${skips.inputKey} is not an array`);
  return entries.map((entry) => {
    const element: unknown = elements[entry.index];
    const ref: unknown =
      skips.inputKey === 'issues'
        ? element
        : typeof element === 'object' && element !== null
          ? Reflect.get(element, 'issue')
          : undefined;
    if (typeof ref !== 'string') throw fault(opName, 'an input element has no issue reference');
    return { ...entry, issue: ref };
  });
}
