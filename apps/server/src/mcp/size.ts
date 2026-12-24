/**
 * Response size for `execute_operation` (SPEC-061 §4.6). Pure: it runs after the executor has
 * answered, and the executor's answer, the stored replay and the API are never shortened for size.
 *
 * The limit is the UTF-8 size of the whole JSON text. **Nothing inside a result is ever shortened**:
 * a result that doesn't fit is left out whole, never cut and never thinned, because dropping list
 * items would also make `endCursor` skip them. Only error text is cut, and error text isn't stored
 * content. The one list that may be cut is `skipped` (SPEC-022 §6.2): it always has exact counts
 * beside it, because the change is saved and no query can list what was skipped.
 *
 * - A query that is too large is an error (`RESULT_TOO_LARGE`, only used here); running it again is safe.
 * - A mutation that is too large was already saved, so it stays `ok: true`; only its `result` is left out.
 * - An error is made to fit by keeping `candidates`, then `issues`, whole and in order while they fit.
 */
import type { ExecuteResult } from '../executor/execute.js';

export const DEFAULT_MAX_KB = 24;
export const MIN_MAX_KB = 4;
export const MAX_MAX_KB = 512;

/** `message` of an error is at most this many bytes of JSON text. */
const MESSAGE_MAX_BYTES = 1024;
const OPERATION_MAX_CHARS = 200;

/** What the size layer was asked about, for the `surface_mcp_response_too_large_total{kind}` metric. */
export type TooLargeKind = 'query' | 'mutation' | 'error';

export interface Sized {
  /** The JSON value to send as the tool's one text block. */
  readonly body: unknown;
  /** True for every `{ ok: false }` and for `RESULT_TOO_LARGE`. */
  readonly isError: boolean;
  /** Set when something had to be left out. */
  readonly tooLarge?: TooLargeKind;
}

export interface SizeContext {
  readonly maxKb: number;
  /** The kind of the operation that ran, from the catalog. Unknown is treated as a change. */
  readonly kind: 'query' | 'mutation' | undefined;
  readonly operation: string;
  readonly correlationId: string;
}

export function byteLength(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

const kb = (bytes: number) => Math.ceil(bytes / 1024);

export function fitAnswer(answer: ExecuteResult, ctx: SizeContext): Sized {
  const limit = ctx.maxKb * 1024;
  if (!answer.ok) return fitError(answer.error, limit);
  const bytes = byteLength(answer);
  if (bytes <= limit) return { body: answer, isError: false };

  const sizeKb = kb(bytes);
  if (ctx.kind === 'query') {
    return {
      body: {
        ok: false,
        error: {
          code: 'RESULT_TOO_LARGE',
          operation: ctx.operation.slice(0, OPERATION_MAX_CHARS),
          message: tooLargeMessage(sizeKb, ctx),
          sizeKb,
          limitKb: ctx.maxKb,
          correlationId: ctx.correlationId,
        },
      },
      isError: true,
      tooLarge: 'query',
    };
  }
  // The change is saved: this must stay a success (§4.6). Everything but the result is kept.
  const { result, ...kept } = answer;
  const omitted = {
    reason: 'too_large',
    sizeKb,
    hint: 'The change was saved. Don’t run it again. Use a query to read the result.',
  };
  const skipped = skippedOf(result);
  if (skipped === undefined || !isRecord(result)) {
    return { body: { ...kept, resultOmitted: omitted }, isError: false, tooLarge: 'mutation' };
  }

  // A bulk change names the items it skipped, and the client must always be able to tell that the
  // list is incomplete (§4.6): whole entries in order, then `skippedTotal` and `skippedOmitted`.
  const total = skipped.length;
  const counts = (shown: number) =>
    shown < total ? { skippedTotal: total, skippedOmitted: total - shown } : {};
  const { skipped: _list, ...resultRest } = result;
  const withResult = (n: number) => ({
    ...answer,
    result: { ...resultRest, skipped: skipped.slice(0, n), ...counts(n) },
  });
  // The result stays whole when it fits with no entry at all: only the list is cut.
  if (byteLength(withResult(0)) <= limit) {
    const n = mostThatFit(total, (count) => byteLength(withResult(count)) <= limit);
    return { body: withResult(n), isError: false, tooLarge: 'mutation' };
  }
  const withoutResult = (n: number) => ({
    ...kept,
    resultOmitted: omitted,
    skipped: skipped.slice(0, n),
    ...counts(n),
  });
  const n = mostThatFit(total, (count) => byteLength(withoutResult(count)) <= limit);
  return { body: withoutResult(n), isError: false, tooLarge: 'mutation' };
}

/**
 * The most entries, up to `total`, for which `fits` holds. Keeping all of them drops the counts, so
 * it can fit when keeping one fewer (with counts) does not: it is tried first, and the search
 * for fewer is monotone from there.
 */
function mostThatFit(total: number, fits: (count: number) => boolean): number {
  return fits(total) ? total : largest(total - 1, fits);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The `skipped` list inside a result (SPEC-022 §6.2), when the result is a record that has one. */
function skippedOf(result: unknown): readonly unknown[] | undefined {
  if (!isRecord(result)) return undefined;
  const list = result['skipped'];
  return Array.isArray(list) ? list : undefined;
}

function tooLargeMessage(sizeKb: number, ctx: SizeContext): string {
  const set = sizeKb <= MAX_MAX_KB ? `, or set maxKb to ${sizeKb} or more` : '';
  const base = `This result is ${sizeKb} KB and the limit is ${ctx.maxKb} KB. Ask for fewer fields, a smaller limit or a narrower filter${set}.`;
  if (ctx.operation !== 'issue.get') return base;
  return `${base} For a long description, send fields ["version", "description.json"] with maxKb ${MAX_MAX_KB}.`;
}

// ---------------------------------------------------------------------------------------------
// Errors

type ListItem = unknown;

interface ErrorLike {
  readonly code: string;
  readonly message: string;
  readonly operation?: string | undefined;
  readonly retryAfter?: number | undefined;
  readonly correlationId: string;
  readonly candidates?: readonly ListItem[] | undefined;
  readonly issues?: readonly ListItem[] | undefined;
}

/** `text` cut so that its JSON form is at most `maxBytes`, ending with "…" when it was cut. */
export function cutText(text: string, maxBytes: number): string {
  if (byteLength(text) <= maxBytes) return text;
  const chars = [...text];
  let low = 0;
  let high = chars.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (byteLength(`${chars.slice(0, middle).join('')}…`) <= maxBytes) low = middle;
    else high = middle - 1;
  }
  return `${chars.slice(0, low).join('')}…`;
}

/** The largest `n` in `0..max` for which `fits(n)` holds, when `fits` only gets harder as `n` grows. */
function largest(max: number, fits: (n: number) => boolean): number {
  let low = 0;
  let high = max;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(middle)) low = middle;
    else high = middle - 1;
  }
  return low;
}

function fitError(error: ErrorLike, limit: number): Sized {
  const core = {
    code: error.code,
    ...(error.operation === undefined
      ? {}
      : { operation: error.operation.slice(0, OPERATION_MAX_CHARS) }),
    message: cutText(error.message, MESSAGE_MAX_BYTES),
    ...(error.retryAfter === undefined ? {} : { retryAfter: error.retryAfter }),
    correlationId: error.correlationId,
  };
  const candidates = error.candidates ?? [];
  const issues = error.issues ?? [];

  // The body for a given number of kept items, exactly as it will be sent. Every size below is
  // measured on this, so no counter or comma can be forgotten.
  const build = (keptCandidates: number, keptIssues: number) => {
    const extra: Record<string, unknown> = {};
    if (keptCandidates > 0) extra['candidates'] = candidates.slice(0, keptCandidates);
    if (candidates.length > keptCandidates) {
      extra['candidatesOmitted'] = candidates.length - keptCandidates;
    }
    if (keptIssues > 0) extra['issues'] = issues.slice(0, keptIssues);
    if (issues.length > keptIssues) extra['issuesOmitted'] = issues.length - keptIssues;
    return { ok: false, error: { ...core, ...extra } };
  };

  // Candidates have the first claim on the room (with every issue counted as left out), then
  // issues take what is left. Both searches are exact and monotone: more items never take less.
  const keptCandidates = largest(candidates.length, (n) => byteLength(build(n, 0)) <= limit);
  const keptIssues = largest(issues.length, (n) => byteLength(build(keptCandidates, n)) <= limit);
  const body = build(keptCandidates, keptIssues);
  const cut = byteLength(error.message) > MESSAGE_MAX_BYTES;
  const left = candidates.length + issues.length - keptCandidates - keptIssues;
  return left > 0 || cut ? { body, isError: true, tooLarge: 'error' } : { body, isError: true };
}
