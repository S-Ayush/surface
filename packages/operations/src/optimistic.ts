/** A row in the client store, as `optimistic()` sees it. */
export type StoreRow = Readonly<Record<string, unknown>>;

/**
 * What `optimistic(store, input)` may touch (SPEC-003 §8). The client store implements it
 * over the overlay (PLAN-002 S8): reads (`get`, `find`) see base + overlay, and writes go to the
 * overlay only.
 * `ref` is any form the model's reference type accepts (an id, `ENG`, `me`, …); the store
 * resolves it with the client resolvers.
 */
export interface OptimisticStore {
  /** Fixed for the whole mutation. Use it instead of `Date.now()` so replays are deterministic. */
  readonly now: Date;
  /**
   * The row as base plus the pending mutations so far show it, archived rows included. A model
   * that archives declares `archivedAt` (SPEC-011 §5.5), and `get` returns it like any field.
   */
  get(model: string, ref: string): StoreRow | undefined;
  /**
   * The rows of `model` whose fields equal every value in `fields` (strict equality), for rows
   * that neither an id nor a reference names, e.g. a membership by team and user:
   * `store.find('TeamMembership', { teamId, userId })`. Sees what `get` sees: base plus the
   * pending mutations so far, archived rows included (with `archivedAt` like any field), deleted
   * ones not. Ordered by id, so every replay sees the same rows in the same order (SPEC-011 §6.3).
   * Empty for a model the client doesn't hold.
   */
  find(model: string, fields: StoreRow): readonly StoreRow[];
  /**
   * The nearest row before (`'prev'`) or after (`'next'`) the row `ref` names, in the model's
   * manual order, skipping the ids in `skip` (PLAN-020 S10, SPEC-020 §4.2). Only Issue has an
   * order: `(sortOrder, id)` in byte order, over live rows (not archived, not deleted) as base plus
   * the pending mutations so far show them. `undefined` at either end, for a row the store lacks,
   * and for a model without an order. Reads of a replay are deterministic: the same store gives
   * the same row. The model's rows all count as read by the mutation.
   */
  neighbour(
    model: string,
    ref: string,
    direction: 'prev' | 'next',
    skip?: ReadonlySet<string>,
  ): StoreRow | undefined;
  patch(model: string, ref: string, changes: StoreRow): void;
  /** New rows carry a client-generated UUIDv7 `id` (SPEC-003 §8). */
  insert(model: string, row: StoreRow & { readonly id: string }): void;
  /** Marks the row archived and, when the model declares `archivedAt`, sets it to `now`. */
  archive(model: string, ref: string): void;
  /**
   * Clears the archived mark and, when the model declares `archivedAt`, sets it to `null`
   * (SPEC-011 §6.3; restore's `optimistic`, SPEC-015).
   */
  unarchive(model: string, ref: string): void;
  remove(model: string, ref: string): void;
}

/**
 * Thrown by an `optimistic()` when the store already shows that the server will refuse the
 * mutation, with the server's message (SPEC-010 §5: `status.delete` of a status the replica shows
 * an issue on). The client's `dispatch` throws it and queues nothing, so no request is sent. A
 * replay that throws it (an issue arrived after the dispatch) only drops the mutation's effect;
 * the queued mutation still goes to the server, which decides.
 */
export class OptimisticRefusal extends Error {
  override readonly name = 'OptimisticRefusal';
}
