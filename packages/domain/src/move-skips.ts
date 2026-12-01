/**
 * The skip rule for block moves (SPEC-020 §4.3 item 2). A bulk call that names another element of
 * the same call as `after` or `before` must not use that element's old key when the server skips
 * it. PLAN-022's `issue.bulkUpdate` handler calls this, and the placement engine uses its result.
 */
import type { MovePosition } from './move-anchors.js';

/** One element of a bulk call: its issue and the `position` it was sent with, as resolved ids. */
export interface PositionPatch {
  readonly id: string;
  readonly position?: {
    readonly after?: string | null | undefined;
    readonly before?: string | null | undefined;
  } | null;
}

type Side = 'after' | 'before';

/**
 * Follows `side` from patch `from`: a neighbour that names a skipped element is replaced by that
 * element's own neighbour on the same side, along the chain. A loop, or a chain whose last link
 * names nothing, ends as absent (`null`). A neighbour that names no element of the call, or an
 * element that applies, is the answer.
 */
function follow(
  patches: readonly PositionPatch[],
  indexById: ReadonlyMap<string, number>,
  skipped: ReadonlySet<number>,
  from: number,
  side: Side,
): string | null {
  const seen = new Set<number>([from]);
  let ref = patches[from]?.position?.[side] ?? null;
  while (ref !== null) {
    const at = indexById.get(ref);
    // A loop is checked before a skip: `A {after: B}` skipped with `B {after: A}` would
    // otherwise give B itself as its anchor (M6, 2026-12-01). `seen` starts with `from`, so an
    // element that names itself ends as absent too.
    if (at !== undefined && seen.has(at)) return null;
    if (at === undefined || !skipped.has(at)) return ref;
    // The chain follows the input as given, never anything about the skipped issue, so an
    // invisible skipped element acts exactly like an unknown one (SPEC-020 AC-11).
    seen.add(at);
    ref = patches[at]?.position?.[side] ?? null;
  }
  return null;
}

/**
 * The `position` each element of a call really gets once `skippedIndexes` (indexes into
 * `patches`) are left out: `after` naming a skipped element becomes that element's own `after`,
 * `before` its own `before`, along the chain; a loop or an unresolved end is absent. The result
 * has one entry per patch, in input order: `null` for a skipped element and for one left with
 * neither side. Ids must be in one form (resolved, normalised): the same issue named as `ENG-42`
 * and as its UUID is the caller's to unify, since this compares strings.
 */
export function resolveSkippedAnchors(
  patches: readonly PositionPatch[],
  skippedIndexes: Iterable<number>,
): (MovePosition | null)[] {
  const skipped = new Set(skippedIndexes);
  const indexById = new Map<string, number>();
  patches.forEach((patch, index) => {
    if (!indexById.has(patch.id)) indexById.set(patch.id, index);
  });
  return patches.map((_, index) => {
    if (skipped.has(index)) return null;
    const after = follow(patches, indexById, skipped, index, 'after');
    const before = follow(patches, indexById, skipped, index, 'before');
    if (after !== null && before !== null) return { after, before };
    if (after !== null) return { after };
    if (before !== null) return { before };
    return null;
  });
}
