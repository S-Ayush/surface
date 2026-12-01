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
import {
  MAX_SKIPPED_MESSAGE_BYTES,
  MAX_SKIPPED_PATH_SEGMENT_BYTES,
  MAX_SKIPPED_PATH_SEGMENTS,
  MAX_SKIPPED_PER_RESULT,
} from '@surface/sync-protocol';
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
export function storableText(text: string, maxBytes = MAX_SKIPPED_MESSAGE_BYTES): string {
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
 * field name or a non-negative integer, at most 32 bytes once made storable) and bounds it
 * (messages through `storableText`). More than 250 entries is a fault, never a silent cut: a
 * dropped skip would read as "applied" (SPEC-022 §6.2 item 4). Throws a plain `Error`
 * (`INTERNAL`) for a bad list.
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
  if (list.length > MAX_SKIPPED_PER_RESULT) throw fault(opName, 'more than 250 entries');
  const seen = new Set<number>();
  const checked: SkipEntry[] = [];
  for (const skip of list) {
    const { index } = skip;
    if (!Number.isSafeInteger(index) || index < 0 || index >= elements.length) {
      throw fault(opName, 'an index is outside the input array');
    }
    if (seen.has(index)) throw fault(opName, 'an index is named twice');
    seen.add(index);
    checked.push({
      index,
      code: skip.code,
      message: storableText(skip.message),
      ...(skip.path === undefined ? {} : { path: checkedPath(opName, skip.path) }),
    });
  }
  return checked;
}

/**
 * What the executor calls after the handler: the checked list for an operation that declares
 * `skips`, and `undefined` for one that doesn't. An operation without `skips` that reported a
 * skip is a fault (`INTERNAL`): the skip would otherwise vanish and the change read as complete.
 * The error names the operation and the count only.
 */
export function skipsAfterHandler(
  def: { readonly name: string; readonly skips?: OperationSkips },
  input: unknown,
  list: readonly RawSkip[],
): SkipEntry[] | undefined {
  if (def.skips === undefined) {
    if (list.length > 0) {
      throw new Error(`${def.name} reported ${list.length} skips but does not declare skips`);
    }
    return undefined;
  }
  return checkSkips(def.name, def.skips, input, list);
}

/** A path segment is made storable first, then must still fit its 32 bytes. */
function checkedPath(opName: string, path: readonly SkipPathSegment[]): SkipPathSegment[] {
  if (path.length > MAX_SKIPPED_PATH_SEGMENTS) throw fault(opName, 'a path is too long');
  return path.map((segment) => {
    if (typeof segment === 'number') {
      if (!Number.isSafeInteger(segment) || segment < 0) {
        throw fault(opName, 'a path segment is not a field name or an index');
      }
      return segment;
    }
    const clean = wellFormedText(segment);
    if (clean === '' || encoder.encode(clean).length > MAX_SKIPPED_PATH_SEGMENT_BYTES) {
      throw fault(opName, 'a path segment is not a field name or an index');
    }
    return clean;
  });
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
