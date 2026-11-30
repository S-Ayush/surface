/**
 * Undo helpers for moves in the manual order (SPEC-020 §4.2, §4.3 item 11). Pure over a read-only
 * view of the held issues' `(sortOrder, id)` order. PLAN-022's `inverse` hook and undo stack call
 * them; the client store supplies the read (PLAN-020 S10, `OptimisticStore.neighbour`).
 */
import type { MovePosition } from './move-anchors.js';

/** A held issue in the global order: reads order by `(sortOrder, id)`. */
export interface OrderRow {
  readonly id: string;
  readonly sortOrder: string;
}

/** The store as it was before the dispatch. */
export interface OrderRead {
  /**
   * The nearest held issue before (`'prev'`) or after (`'next'`) `id` in the global order whose id
   * is not in `skip`, or `null` at an end.
   */
  neighbour(id: string, direction: 'prev' | 'next', skip: ReadonlySet<string>): OrderRow | null;
}

/**
 * Moved issues that were consecutive in the global order, with the held issue just before them
 * (`pred`) and just after them (`succ`), both unmoved by construction (`null` at an end).
 * `members` are in ascending pre-dispatch order.
 */
export interface OrderRun {
  readonly pred: string | null;
  readonly members: readonly string[];
  readonly succ: string | null;
}

/** An inverse patch: where `id` goes back to (`null`: no `position`). */
export interface InversePatch {
  readonly id: string;
  readonly position: MovePosition | null;
}

const NONE: ReadonlySet<string> = new Set();

/** The global order, `(sortOrder, id)`; plain `<` on ASCII keys is the byte order of SQL's "C". */
function compareRows(a: OrderRow, b: OrderRow): number {
  if (a.sortOrder !== b.sortOrder) return a.sortOrder < b.sortOrder ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * The runs of the moved issues, from the store **before** the first dispatch (§4.3 item 11).
 * `moved` is the whole action (all its chunks) with each issue's held `sortOrder`.
 */
export function preOrderRuns(moved: readonly OrderRow[], read: OrderRead): OrderRun[] {
  const unique = [...new Map(moved.map((row) => [row.id, row])).values()].sort(compareRows);
  const runs: OrderRun[] = [];
  let members: string[] = [];
  const close = (): void => {
    const first = members[0];
    const last = members[members.length - 1];
    if (first === undefined || last === undefined) return;
    runs.push({
      pred: read.neighbour(first, 'prev', NONE)?.id ?? null,
      members,
      succ: read.neighbour(last, 'next', NONE)?.id ?? null,
    });
    members = [];
  };
  for (const row of unique) {
    const last = members[members.length - 1];
    if (last !== undefined && read.neighbour(last, 'next', NONE)?.id !== row.id) close();
    members.push(row.id);
  }
  close();
  return runs;
}

/**
 * The inverse `position` of the issues that really moved (`moved`: the part of the action that
 * applied), in ascending pre-dispatch order. In a run's sequence `pred, m1, … mk, succ`, `after`
 * is the issue's immediate predecessor, moved or not (an earlier patch has already put a moved
 * one back), and `before` the next element that is **not** in `moved`; `null` at an end, and no
 * `position` when both are `null`. The first patch of every chunk after the first (a chunk is
 * `chunkSize` patches of this list, 250 by default) is `{before}` alone when its `before` is not
 * `null`, so it lands directly above that anchor whether or not earlier chunks restored; with a
 * `null` `before` it keeps `{after}`. Never built by deleting patches from a wider inverse: call
 * it again with the narrower `moved` (E42).
 */
export function positionInverses(
  runs: readonly OrderRun[],
  moved: Iterable<string>,
  chunkSize = 250,
): InversePatch[] {
  const applied = new Set(moved);
  const out: InversePatch[] = [];
  for (const run of runs) {
    const sequence = [run.pred, ...run.members, run.succ];
    // One backward pass: `nextUnmoved[i]` is the first element after `i` that is not in `applied`
    // (`null` at the end of the sequence, or when that element is the missing `succ`).
    const nextUnmoved: (string | null)[] = new Array<string | null>(sequence.length).fill(null);
    for (let i = sequence.length - 2; i >= 0; i--) {
      const next = sequence[i + 1] ?? null;
      nextUnmoved[i] = next === null || !applied.has(next) ? next : (nextUnmoved[i + 1] ?? null);
    }
    for (let i = 1; i <= run.members.length; i++) {
      const id = sequence[i];
      if (id === null || id === undefined || !applied.has(id)) continue;
      const after = sequence[i - 1] ?? null;
      const before = nextUnmoved[i] ?? null;
      const startsLaterChunk = out.length > 0 && out.length % chunkSize === 0;
      let position: MovePosition | null;
      if (startsLaterChunk && before !== null) position = { before };
      else if (after !== null && before !== null) position = { after, before };
      else if (after !== null) position = { after };
      else if (before !== null) position = { before };
      else position = null;
      out.push({ id, position });
    }
  }
  return out;
}

/** The held issues just before and just after an issue that are not in the moved set. */
export interface PlacedNeighbours {
  readonly prev: string | null;
  readonly next: string | null;
}

/**
 * The nearest held issues just before and just after `issueId` that are not in `moved` (the
 * **global** neighbours, so another column's rows between two cards count). The undo entry
 * records them once the forward is confirmed (§4.3 item 11). Ids only: a place is compared
 * through `isStillPlaced`, never by key.
 */
export function placedNeighbours(
  issueId: string,
  moved: Iterable<string>,
  read: OrderRead,
): PlacedNeighbours {
  const skip = new Set(moved);
  skip.add(issueId);
  return {
    prev: read.neighbour(issueId, 'prev', skip)?.id ?? null,
    next: read.neighbour(issueId, 'next', skip)?.id ?? null,
  };
}

/**
 * Whether the order part of an undo entry is **unchanged**: the issue is still strictly between
 * its recorded `prev` and `next` in the current `(sortOrder, id)` order. A side that was `null`,
 * or whose issue is no longer held, is not checked; an issue that isn't held counts as changed.
 * It compares places, never keys, so a server key replacing the prediction, a re-space and other
 * teams' issues loading change nothing (AC-30).
 */
export function isStillPlaced(
  issueId: string,
  placed: PlacedNeighbours,
  get: (id: string) => OrderRow | null,
): boolean {
  const issue = get(issueId);
  if (issue === null) return false;
  const prev = placed.prev === null ? null : get(placed.prev);
  const next = placed.next === null ? null : get(placed.next);
  if (prev !== null && compareRows(prev, issue) >= 0) return false;
  if (next !== null && compareRows(issue, next) >= 0) return false;
  return true;
}
