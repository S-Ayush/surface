// Test support for PLAN-020 S3: a fake global order and a fake server for block moves. It places
// an issue the way SPEC-020 §4.3 item 3 describes at the level the tests need, and uses nothing
// of the code under test: "after A" alone puts it directly after A, "before B" alone directly
// before B, "after A, before B" with A above B puts it in a random place between them (the real
// key is random jitter in that gap), and an anchor that isn't in the list is absent. With A not
// above B ("lo >= hi") it goes directly after A.
import {
  blockPositions,
  resolveSkippedAnchors,
  type BlockChunk,
  type MoveAnchors,
  type MovePosition,
  type OrderRead,
  type OrderRow,
} from '../src/index.js';

/** A deterministic, roughly uniform source from a seed (a 32-bit LCG, enough for tests). */
export function seeded(seed: number): (bound: number) => number {
  let state = seed >>> 0;
  return (bound) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * bound);
  };
}

/**
 * Moves `id` in `list` (in place) to where `position` says; no usable position keeps its place.
 * `random(bound)` picks the slot between two anchors; the default always takes the lowest, which
 * is "directly after A", so fixed examples read plainly.
 */
export function place(
  list: string[],
  id: string,
  position: MovePosition | null,
  random: (bound: number) => number = () => 0,
): void {
  const index = list.indexOf(id);
  if (position === null) return;
  const hasAfter = position.after !== undefined && list.includes(position.after);
  const hasBefore = position.before !== undefined && list.includes(position.before);
  if (!hasAfter && !hasBefore) return;
  if (index >= 0) list.splice(index, 1);
  if (hasAfter && position.after !== undefined) {
    const after = list.indexOf(position.after);
    const before = position.before === undefined ? -1 : list.indexOf(position.before);
    // The slots between A and B: right after A up to right before B.
    const slot = hasBefore && before > after ? after + 1 + random(before - after) : after + 1;
    list.splice(slot, 0, id);
  } else if (position.before !== undefined) {
    list.splice(list.indexOf(position.before), 0, id);
  }
}

export interface BlockRun {
  /** The global order after every chunk ran. */
  readonly list: readonly string[];
  /** The issues that really moved (not skipped, not in a rejected chunk). */
  readonly applied: readonly string[];
  /** The chunks as dispatched, with the positions the server really used. */
  readonly dispatched: readonly BlockChunk[];
}

/**
 * Dispatches a block as `blockPositions` says. `skipped` issues are left out by the server and
 * `rejected` chunks (by view index) fail whole. Skipped neighbours go through
 * `resolveSkippedAnchors`, like the bulk handler.
 */
export function runBlock(
  start: readonly string[],
  ids: readonly string[],
  anchors: MoveAnchors,
  chunkSize: number,
  {
    skipped = new Set<string>(),
    rejected = new Set<number>(),
    random = (): number => 0,
  }: {
    skipped?: ReadonlySet<string>;
    rejected?: ReadonlySet<number>;
    random?: (bound: number) => number;
  } = {},
): BlockRun {
  const list = [...start];
  const applied = new Set<string>();
  const dispatched = blockPositions(ids, anchors, chunkSize);
  for (const chunk of dispatched) {
    if (rejected.has(chunk.index)) continue;
    const skippedIndexes = chunk.patches.flatMap((p, i) => (skipped.has(p.id) ? [i] : []));
    const positions = resolveSkippedAnchors(
      chunk.patches.map((p) => ({ id: p.id, position: p.position })),
      skippedIndexes,
    );
    chunk.patches.forEach((patch, i) => {
      if (skipped.has(patch.id)) return;
      place(list, patch.id, positions[i] ?? null, random);
      applied.add(patch.id);
    });
  }
  return { list, applied: ids.filter((id) => applied.has(id)), dispatched };
}

/** A read-only store of held issues in the order of `ids`, with `sortOrder` keys that follow it. */
export function fakeStore(ids: readonly string[]): {
  readonly rows: readonly OrderRow[];
  readonly read: OrderRead;
  readonly get: (id: string) => OrderRow | null;
} {
  const rows = ids.map((id, i) => ({ id, sortOrder: `k${String(i).padStart(6, '0')}` }));
  const byId = new Map(rows.map((row) => [row.id, row]));
  return {
    rows,
    get: (id) => byId.get(id) ?? null,
    read: {
      neighbour(id, direction, skip) {
        let i = ids.indexOf(id);
        const step = direction === 'prev' ? -1 : 1;
        for (i += step; i >= 0 && i < rows.length; i += step) {
          const row = rows[i];
          if (row !== undefined && !skip.has(row.id)) return row;
        }
        return null;
      },
    },
  };
}

/** The issues of `list` that are in `members`, in order: what a column shows. */
export function column(list: readonly string[], members: ReadonlySet<string>): string[] {
  return list.filter((id) => members.has(id));
}
