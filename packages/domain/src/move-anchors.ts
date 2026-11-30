/**
 * Anchors and block positions for moving issues in the manual order (SPEC-020 §3.6 items 2 and 6,
 * §4.2). Pure: the web client (drop, keyboard) and PLAN-022's selection moves build `position`
 * from these, so a patch never names a moved issue or an issue of an earlier chunk (AC-31, AC-33).
 */

/** The `position` of an `issue.update` patch: at least one side is set (SPEC-020 §4.3 item 1). */
export interface MovePosition {
  readonly after?: string;
  readonly before?: string;
}

/** The nearest unmoved issue above and below a drop line (`null` when there is none). */
export interface MoveAnchors {
  readonly up: string | null;
  readonly down: string | null;
}

/** One issue of a block and the `position` it is sent with (`null`: no `position`, it keeps its key). */
export interface BlockPatch {
  readonly id: string;
  readonly position: MovePosition | null;
}

/** One `issue.bulkUpdate` chunk: `index` is its place in view order, `patches` are in view order. */
export interface BlockChunk {
  readonly index: number;
  readonly patches: readonly BlockPatch[];
}

/**
 * The anchors of a drop line or a keyboard move (SPEC-020 §3.6 item 2). `rows` are the issue ids
 * of the visible rows in view order (an issue shown in several columns appears once per copy),
 * `line` is the number of rows above the line (0 to `rows.length`), and `moved` are the issues
 * being moved. The anchors are the nearest rows above and below the line whose id is **not** in
 * `moved`, walking outward past rows that are: the dragged issue's own row, selected rows and
 * another copy of the dragged issue are never an anchor (E38). Throws when `line` isn't a whole
 * number from 0 to `rows.length`.
 */
export function positionFor(
  rows: readonly string[],
  line: number,
  moved: Iterable<string>,
): MoveAnchors {
  // SPEC-020 doesn't allow a line outside the rows, so a caller bug is loud, not clamped.
  if (!Number.isInteger(line) || line < 0 || line > rows.length) {
    throw new Error(`Drop line must be a whole number from 0 to ${rows.length}, got ${line}`);
  }
  const skip = new Set(moved);
  const at = line;
  let up: string | null = null;
  for (let i = at - 1; i >= 0; i--) {
    const id = rows[i];
    if (id !== undefined && !skip.has(id)) {
      up = id;
      break;
    }
  }
  let down: string | null = null;
  for (let i = at; i < rows.length; i++) {
    const id = rows[i];
    if (id !== undefined && !skip.has(id)) {
      down = id;
      break;
    }
  }
  return { up, down };
}

function positionOf(after: string | null, before: string | null): MovePosition | null {
  if (after !== null && before !== null) return { after, before };
  if (after !== null) return { after };
  if (before !== null) return { before };
  return null;
}

/**
 * The `position` of each issue of a selection placed as a block, and the order its chunks are
 * dispatched in (SPEC-020 §3.6 item 6). `ids` are the selection in view order, split into chunks
 * of `chunkSize`. Three cases, chosen so that a skipped issue or a rejected chunk never changes
 * where the rest lands, and no patch names an issue of another chunk:
 * - (a) `down` exists: chunks go in view order. The first patch of chunk 1 is
 *   `{after: up, before: down}` (`{before: down}` without `up`), the first patch of every later
 *   chunk `{before: down}` alone, every other patch `{after: previous, before: down}`.
 * - (b) only `up`: chunks go in reverse view order. The first patch of each chunk is
 *   `{after: up}`, every other `{after: previous}`.
 * - (c) neither: the block's first issue keeps its key (no `position`); chunks go in reverse
 *   order, the first patch of each other chunk is `{after: first issue}`, every other
 *   `{after: previous}`.
 * The result lists the chunks in dispatch order.
 */
export function blockPositions(
  ids: readonly string[],
  anchors: MoveAnchors,
  chunkSize: number,
): BlockChunk[] {
  if (!Number.isInteger(chunkSize) || chunkSize < 1) {
    throw new Error(`Chunk size must be a positive integer, got ${chunkSize}`);
  }
  const { up, down } = anchors;
  const first = ids[0];
  const chunks: BlockChunk[] = [];
  for (let start = 0; start < ids.length; start += chunkSize) {
    const index = chunks.length;
    const patches: BlockPatch[] = [];
    for (let i = start; i < Math.min(start + chunkSize, ids.length); i++) {
      const id = ids[i] ?? '';
      const previous = i > start ? (ids[i - 1] ?? null) : null;
      let position: MovePosition | null;
      if (down !== null) {
        // (a) Later chunks start `{before: down}` alone: directly above `down`, after the rest.
        position =
          previous !== null
            ? positionOf(previous, down)
            : index === 0
              ? positionOf(up, down)
              : positionOf(null, down);
      } else if (up !== null) {
        // (b) `up` is an unmoved row that no chunk changes.
        position = positionOf(previous ?? up, null);
      } else if (i === 0) {
        // (c) The first issue is the anchor: it keeps its key.
        position = null;
      } else {
        position = positionOf(previous ?? first ?? null, null);
      }
      patches.push({ id, position });
    }
    chunks.push({ index, patches });
  }
  // (b) and (c) go in reverse, so each chunk lands directly after the same anchor.
  return down === null ? chunks.reverse() : chunks;
}
