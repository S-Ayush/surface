/**
 * Helpers for `inverse()` (SPEC-022 §4.3; PLAN-022 S20). An inverse runs the operation's own
 * `optimistic` over a scratch copy of the pre-state and reads what it would change, so the
 * inverse and the prediction can never disagree about what an action does (status by name, the
 * exclusive-label rule, a no-op).
 */
import type { MovePosition, OrderRead, OrderRow } from '@surface/domain';
import { positionInverses, preOrderRuns } from '@surface/domain';
import type { InverseRead } from '../define.js';
import type { OptimisticStore, StoreRow } from '../optimistic.js';

export interface ScratchStore extends OptimisticStore {
  /** What `patch` wrote to the row with this id, merged in call order. */
  patchesOf(id: string): StoreRow | undefined;
}

/**
 * A store over `read` that keeps patches in memory and never touches it. `insert`, `archive`,
 * `unarchive` and `remove` are ignored: the issue predictions only patch.
 */
export function scratchStore(read: InverseRead): ScratchStore {
  const patches = new Map<string, Record<string, unknown>>();
  const key = (model: string, id: string) => `${model}\0${id}`;
  const merged = (model: string, row: StoreRow | undefined): StoreRow | undefined => {
    const id = row?.['id'];
    if (row === undefined || typeof id !== 'string') return row;
    const changes = patches.get(key(model, id));
    return changes === undefined ? row : { ...row, ...changes };
  };
  return {
    now: new Date(0),
    get: (model, ref) => merged(model, read.get(model, ref)),
    find: (model, fields) => read.find(model, fields).map((row) => merged(model, row) ?? row),
    neighbour: (model, ref, direction, skip) => read.neighbour(model, ref, direction, skip),
    patch(model, ref, changes) {
      const id = read.get(model, ref)?.['id'];
      if (typeof id !== 'string') return;
      patches.set(key(model, id), { ...patches.get(key(model, id)), ...changes });
    },
    insert: () => undefined,
    archive: () => undefined,
    unarchive: () => undefined,
    remove: () => undefined,
    patchesOf: (id) => patches.get(key('Issue', id)),
  };
}

/** The ids of a row's array field, `[]` when it holds none. */
export function idList(row: StoreRow | undefined, field: string): string[] {
  const value = row?.[field];
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/** `ids` in chunks of at most `size`, in order. */
export function chunked<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < items.length; at += size) out.push(items.slice(at, at + size));
  return out;
}

/** `read.neighbour` for `Issue`, in the shape the move-undo helpers take (PLAN-022 S21). */
export function orderRead(read: InverseRead): OrderRead {
  return {
    neighbour: (id, direction, skip) => {
      const row = read.neighbour('Issue', id, direction, skip);
      const found = row?.['id'];
      const sortOrder = row?.['sortOrder'];
      return typeof found === 'string' && typeof sortOrder === 'string'
        ? { id: found, sortOrder }
        : null;
    },
  };
}

/**
 * Where each moved issue goes back to, from the store before the action (SPEC-020 §4.3 item 11):
 * ascending pre-dispatch order, with the first patch of each later chunk anchored on its own.
 * `null`: no `position` (the issue has no held neighbour on either side).
 */
export function orderInverse(
  moved: readonly OrderRow[],
  read: InverseRead,
  chunkSize: number,
): { readonly id: string; readonly position: MovePosition | null }[] {
  const runs = preOrderRuns(moved, orderRead(read));
  return positionInverses(
    runs,
    moved.map((row) => row.id),
    chunkSize,
  );
}
