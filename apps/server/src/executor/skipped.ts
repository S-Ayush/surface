/**
 * The two steps that put `skipped` into an API answer (SPEC-022 §6.2 item 4, AC-12). Nothing else
 * adds or restores it, and an operation without `skips` never goes through either.
 *
 * `execute.ts` stores the output inside the transaction, before `fields` shaping, so one step
 * can't do both jobs: `attachSkipped` runs right after the handler (the stored output holds the
 * whole list), and `restoreSkipped` runs after `shapeOutput` (which would drop it), for a new
 * call and a replay alike. A replay uses the stored output, never `ctx.skips`.
 */
import type { ApiSkipEntry } from './skips.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Adds `skipped` to a handler's raw return, before the output schema check. A return that
 * has its own `skipped` is a handler fault (`INTERNAL`): the channel is the only source.
 */
export function attachSkipped(
  opName: string,
  raw: unknown,
  list: readonly ApiSkipEntry[],
): Record<string, unknown> {
  if (!isRecord(raw)) throw new Error(`${opName} must return an object to carry skipped`);
  if (Object.hasOwn(raw, 'skipped')) {
    throw new Error(`${opName} returned its own skipped. Report skips with ctx.skips.add`);
  }
  return { ...raw, skipped: list };
}

/**
 * Copies `skipped` from `full` into the shaped answer, last, after `fields` and any cut.
 * `full` must be what the caller may see: never pass the stored result of a replay whose access
 * has shrunk, or of a key that can't read (SPEC-061 §4.7, SPEC-060 §5.6); those answers have no
 * result, and `shaped` is then not a record, so nothing is added. An answer that leaves out the
 * whole result (`undefined`) gets no `skipped` and no `[]`.
 */
export function restoreSkipped(shaped: unknown, full: unknown): unknown {
  if (!isRecord(shaped) || !isRecord(full) || !Object.hasOwn(full, 'skipped')) return shaped;
  return { ...shaped, skipped: full.skipped };
}
