// Splitting a selection into operations (SPEC-022 §4.3, E17; PLAN-022 S14). Pure.

/** One `issue.bulkUpdate` takes at most this many patches (SPEC-022 §4.2). */
export const BULK_CHUNK_SIZE = 250;
/** More than this is refused before anything is sent (E17). */
export const BULK_MAX_ISSUES = 1000;
export const BULK_TOO_MANY = 'Select at most 1,000 issues to change them together.';

/** The items in order, in groups of at most `size`: every item once, none empty. */
export function chunk<T>(items: readonly T[], size: number = BULK_CHUNK_SIZE): T[][] {
  if (!Number.isInteger(size) || size < 1) throw new Error('A chunk holds at least one item.');
  const out: T[][] = [];
  for (let at = 0; at < items.length; at += size) out.push(items.slice(at, at + size));
  return out;
}

/** The chunks of a selection, or the refusal (nothing is sent) when it is over the limit. */
export function chunkSelection<T>(
  items: readonly T[],
): { readonly chunks: T[][] } | { readonly refused: string } {
  if (items.length > BULK_MAX_ISSUES) return { refused: BULK_TOO_MANY };
  return { chunks: chunk(items) };
}
