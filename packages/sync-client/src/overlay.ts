/**
 * The optimistic overlay (SPEC-002 §5.2, sync-protocol.md §5.2): base state
 * plus the effect of every pending mutation, applied in seq order by running
 * each operation's `optimistic(store, input)` against a **draft**.
 *
 * - The draft holds only rows the mutations wrote; everything else reads
 *   through to base. Its rows become the pool's overlays, so views show
 *   `overlay ?? base`.
 * - Each mutation runs in its own layer. If `optimistic()` throws, or leaves a
 *   row its model rejects, that layer is dropped: the mutation shows no effect
 *   until the server answers, and the other mutations are unaffected.
 * - A new mutation is applied on top of the current draft (`push`), so the
 *   overlay changes in the same MobX batch as the dispatch (AC-5).
 * - `rebuild` starts again from base. The store calls it when the mutation
 *   list changes (confirmed, rejected) or when a delta touches a row some
 *   mutation read or wrote (`dependsOn`); deltas elsewhere cost nothing.
 */
import type { RefEntity, RefType } from '@surface/domain';
import { isUuid } from '@surface/domain';
import type { ModelRow } from '@surface/domain/model';
import {
  OptimisticRefusal,
  type AnyOperation,
  type OptimisticStore,
  type StoreRow,
} from '@surface/operations';
import { runInAction } from 'mobx';
import { decodeRow } from './bootstrap.js';
import { ORDERED_FIELDS, OrderedIndex } from './indexes.js';
import type { ObjectPool, OverlayState } from './pool.js';
import type { RefSource } from './refs.js';
import { REF_MODELS, createClientRefResolver } from './refs.js';

/** A pending mutation as the overlay runs it. */
export interface OverlayMutation {
  /** Unique within the queue, e.g. `<clientId>:<seq>`. */
  readonly key: string;
  readonly op: AnyOperation;
  /** The parsed input (`z.output`), as `optimistic()` expects it. */
  readonly input: unknown;
  /** The dispatch time, so a replay computes the same rows. */
  readonly now: Date;
}

/** `null`: deleted by a pending mutation. */
type DraftRow = { readonly row: ModelRow; readonly archived: boolean } | null;

/** Which reference format `store.get(model, ref)` accepts besides an id. */
const REF_TYPE_OF: ReadonlyMap<string, RefType> = new Map<string, RefType>([
  [REF_MODELS.TeamRef, 'TeamRef'],
  [REF_MODELS.UserRef, 'UserRef'],
  [REF_MODELS.StatusRef, 'StatusRef'],
  [REF_MODELS.LabelRef, 'LabelRef'],
  [REF_MODELS.IssueRef, 'IssueRef'],
  [REF_MODELS.ViewRef, 'ViewRef'],
]);

const rowKey = (model: string, id: string) => `${model}\u0000${id}`;

/** What a delta can change the overlay through: rows read or written, models searched by name. */
interface Dependencies {
  readonly rows: Set<string>;
  readonly models: Set<string>;
}

const noDependencies = (): Dependencies => ({ rows: new Set(), models: new Set() });

function splitKey(key: string): [model: string, id: string] {
  const at = key.indexOf('\u0000');
  return [key.slice(0, at), key.slice(at + 1)];
}

const NO_IDS: ReadonlySet<string> = new Set();

/** The row is archived by its flag or by a non-null `archivedAt` (SPEC-011 §5.5). */
const isArchived = (state: NonNullable<DraftRow>): boolean =>
  state.archived || (state.row['archivedAt'] ?? null) !== null;

/**
 * The rows pending mutations wrote, keyed `model\0id`, with the ids each model has among them, so
 * a search of one model (`find`, a reference by name) reads that model's writes only. Scanning
 * every write instead made a rebuild quadratic in the pending mutations: 1,000 issue edits took
 * about 60 ms (PLAN-011 S8, `overlay.perf.test.ts`).
 *
 * Always constructed empty and written only through `set`, which keeps the index: nothing passes
 * entries to the constructor, whose `Map` calls would bypass the subclass field.
 */
class Draft extends Map<string, DraftRow> {
  readonly #ids = new Map<string, Set<string>>();
  /** Per ordered model: the live rows the writes so far leave, by (order field, id). */
  readonly #ordered = new Map<string, OrderedIndex>();
  /** The key each such row is indexed under, to remove it when a later write replaces it. */
  readonly #orderedKey = new Map<string, string>();

  override set(key: string, row: DraftRow): this {
    super.set(key, row);
    const [model, id] = splitKey(key);
    const ids = this.#ids.get(model);
    if (ids === undefined) this.#ids.set(model, new Set([id]));
    else ids.add(id);
    const field = ORDERED_FIELDS.get(model);
    if (field !== undefined) this.#place(key, model, id, field, row);
    return this;
  }

  #place(key: string, model: string, id: string, field: string, row: DraftRow): void {
    let index = this.#ordered.get(model);
    if (index === undefined) this.#ordered.set(model, (index = new OrderedIndex()));
    const old = this.#orderedKey.get(key);
    if (old !== undefined) index.remove(old, id);
    this.#orderedKey.delete(key);
    const order = row?.row[field];
    // Archived rows are out of the order, as in the pool's base index.
    if (row !== null && !isArchived(row) && typeof order === 'string') {
      index.add(order, id);
      this.#orderedKey.set(key, order);
    }
  }

  /** The ordered index of `model`'s writes, if any were made. */
  orderedOf(model: string): OrderedIndex | undefined {
    return this.#ordered.get(model);
  }

  /** The ids of `model` written so far, in the order first written (as the map's own order). */
  idsOf(model: string): ReadonlySet<string> {
    return this.#ids.get(model) ?? NO_IDS;
  }
}

export class OverlayEngine {
  readonly #pool: ObjectPool;
  /** The signed-in user's id, for `me` references. */
  readonly #me: () => string | undefined;
  readonly #onError: (mutation: OverlayMutation, error: unknown) => void;
  /** Rows written by pending mutations, as they now stand. */
  #draft = new Draft();
  /** A delta to one of these means `rebuild`. */
  #dependsOn = noDependencies();
  #searchedWrites = 0;

  /**
   * How many pending writes searches (`find`, references by name) have read so far. The overlay
   * perf test checks by this count, not by time, that a rebuild grows linearly with the pending
   * mutations (PLAN-011 S8).
   */
  get searchedWrites(): number {
    return this.#searchedWrites;
  }

  constructor(
    pool: ObjectPool,
    me: () => string | undefined,
    onError: (mutation: OverlayMutation, error: unknown) => void = () => undefined,
  ) {
    this.#pool = pool;
    this.#me = me;
    this.#onError = onError;
  }

  /** Whether a change to this row can change the overlay. */
  dependsOn(model: string, id: string): boolean {
    return this.#dependsOn.models.has(model) || this.#dependsOn.rows.has(rowKey(model, id));
  }

  /**
   * Apply one more mutation on top of the current overlay. Returns the `OptimisticRefusal` its
   * `optimistic()` threw, if it did: the store already shows the server will refuse it, so the
   * dispatch queues nothing (SPEC-010 §5).
   */
  push(mutation: OverlayMutation): OptimisticRefusal | undefined {
    let refusal: OptimisticRefusal | undefined;
    const layer = this.#run(this.#draft, this.#dependsOn, mutation, (error) => {
      if (error instanceof OptimisticRefusal) refusal = error;
    });
    if (layer === undefined) return refusal;
    for (const [key, row] of layer) this.#draft.set(key, row);
    runInAction(() => {
      for (const [key, row] of layer) this.#show(key, row);
    });
    return undefined;
  }

  /** Recompute the overlay from base for these mutations, in order. */
  rebuild(mutations: readonly OverlayMutation[]): void {
    const draft = new Draft();
    const dependsOn = noDependencies();
    for (const mutation of mutations) {
      const layer = this.#run(draft, dependsOn, mutation);
      if (layer) for (const [key, row] of layer) draft.set(key, row);
    }
    const before = this.#draft;
    this.#draft = draft;
    this.#dependsOn = dependsOn;
    runInAction(() => {
      for (const key of before.keys()) if (!draft.has(key)) this.#show(key, undefined);
      for (const [key, row] of draft) this.#show(key, row);
    });
  }

  /** Run one mutation against `draft`; its writes, or `undefined` if it failed. */
  #run(
    draft: Draft,
    dependsOn: Dependencies,
    mutation: OverlayMutation,
    failed: (error: unknown) => void = () => undefined,
  ): Map<string, DraftRow> | undefined {
    return this.#execute(
      draft,
      dependsOn,
      mutation.now,
      (store) => mutation.op.optimistic?.(store, mutation.input),
      (error) => {
        failed(error);
        this.#onError(mutation, error);
      },
    );
  }

  /**
   * A read-only store over base plus every pending mutation, for `inverse()` (SPEC-022 §4.3): the
   * state before the next dispatch. Valid until the next dispatch or rebuild; use it at once.
   */
  view(now: Date = new Date()): Pick<OptimisticStore, 'get' | 'find' | 'neighbour'> {
    let seen: OptimisticStore | undefined;
    this.#execute(
      this.#draft,
      noDependencies(),
      now,
      (store) => {
        seen = store;
      },
      () => undefined,
    );
    if (seen === undefined) throw new Error('The overlay did not hand over a store.');
    const store = seen;
    return {
      get: (model, ref) => store.get(model, ref),
      find: (model, fields) => store.find(model, fields),
      neighbour: (model, ref, direction, skip) => store.neighbour(model, ref, direction, skip),
    };
  }

  /** Builds the store a mutation sees and runs `body` on it; the writes, or `undefined` if it threw. */
  #execute(
    draft: Draft,
    dependsOn: Dependencies,
    now: Date,
    body: (store: OptimisticStore) => void,
    failed: (error: unknown) => void,
  ): Map<string, DraftRow> | undefined {
    const layer = new Map<string, DraftRow>();
    const touched = new Set<string>();
    const searched = new Set<string>();
    const read = (model: string, id: string): DraftRow | undefined => {
      const key = rowKey(model, id);
      touched.add(key);
      if (layer.has(key)) return layer.get(key);
      if (draft.has(key)) return draft.get(key);
      return this.#pool.baseOf(model, id);
    };
    /** Every row of `model` as this mutation sees it; a delta to any of them means `rebuild`. */
    const rowsOf = (model: string): ModelRow[] => {
      if (!this.#pool.has(model)) return [];
      searched.add(model);
      const rows = new Map<string, ModelRow>();
      for (const { row } of this.#pool.baseRows(model)) rows.set(row.id, row);
      const apply = (id: string, state: DraftRow) => {
        if (state === null) rows.delete(id);
        else rows.set(id, state.row);
      };
      // The earlier mutations' writes of this model, then this one's (a layer is small).
      for (const id of draft.idsOf(model)) {
        this.#searchedWrites += 1;
        const state = draft.get(rowKey(model, id));
        if (state !== undefined) apply(id, state);
      }
      for (const [key, state] of layer) {
        this.#searchedWrites += 1;
        const [rowModel, id] = splitKey(key);
        if (rowModel === model) apply(id, state);
      }
      return [...rows.values()];
    };
    // References see base plus the mutations so far, never the screen (review m3).
    const view: RefSource = {
      row: (model, id) => (this.#pool.has(model) ? read(model, id)?.row : undefined),
      rows: (model): RefEntity[] => rowsOf(model),
    };
    const resolver = createClientRefResolver(view, this.#me);
    const idOf = (model: string, ref: string): string | undefined => {
      if (isUuid(ref)) return ref.toLowerCase();
      const type = REF_TYPE_OF.get(model);
      const found = type === undefined ? undefined : resolver.resolve(type, ref);
      return found?.status === 'found' ? found.entity.id : undefined;
    };
    const live = (model: string, ref: string) => {
      const id = idOf(model, ref);
      const current = id === undefined ? undefined : read(model, id);
      return id === undefined || !current ? undefined : { id, current };
    };
    const declaresArchivedAt = (model: string) =>
      this.#pool.model(model).fields['archivedAt'] !== undefined;
    const write = (model: string, data: unknown, archived: boolean) => {
      const row = decodeRow(this.#pool, model, data);
      layer.set(rowKey(model, row.id), { row, archived });
      touched.add(rowKey(model, row.id));
    };

    /**
     * The nearest live row before or after `id` in the model's order (PLAN-020 S10), as base plus
     * the mutations so far show it. Walks the pool's base index and the draft's index past the ids
     * `skip` names and the ids a newer layer rewrote, then compares the best of each with the rows
     * this mutation wrote (a layer is small). Depends on every row of the model: a delta to any of
     * them rebuilds, like a search by name.
     */
    const neighbour = (
      model: string,
      ref: string,
      direction: 'prev' | 'next',
      skip: ReadonlySet<string>,
    ): StoreRow | undefined => {
      const field = ORDERED_FIELDS.get(model);
      const anchor = live(model, ref);
      const key = anchor?.current.row[field ?? ''];
      if (field === undefined || anchor === undefined || typeof key !== 'string') return undefined;
      searched.add(model);
      const written = (id: string) => layer.has(rowKey(model, id));
      const overridden = (id: string) => written(id) || draft.has(rowKey(model, id));
      const best: { key: string; id: string }[] = [];
      const base = this.#pool
        .orderedBase(model)
        ?.index.neighbour(key, anchor.id, direction, (id) => !skip.has(id) && !overridden(id));
      if (base !== undefined) best.push(base);
      const earlier = draft
        .orderedOf(model)
        ?.neighbour(key, anchor.id, direction, (id) => !skip.has(id) && !written(id));
      if (earlier !== undefined) best.push(earlier);
      for (const [layerKey, state] of layer) {
        const [rowModel, id] = splitKey(layerKey);
        const order = state?.row[field];
        if (rowModel !== model || id === anchor.id || skip.has(id)) continue;
        if (state === null || isArchived(state) || typeof order !== 'string') continue;
        const cmp = OrderedIndex.compare(order, id, key, anchor.id);
        if (direction === 'prev' ? cmp < 0 : cmp > 0) best.push({ key: order, id });
      }
      let pick: { key: string; id: string } | undefined;
      for (const candidate of best) {
        if (pick === undefined) pick = candidate;
        else {
          const cmp = OrderedIndex.compare(candidate.key, candidate.id, pick.key, pick.id);
          if (direction === 'prev' ? cmp > 0 : cmp < 0) pick = candidate;
        }
      }
      return pick === undefined ? undefined : read(model, pick.id)?.row;
    };

    const store: OptimisticStore = {
      now,
      get: (model, ref) => live(model, ref)?.current.row,
      neighbour: (model, ref, direction, skip = NO_IDS) => neighbour(model, ref, direction, skip),
      find: (model, fields) => {
        const wanted = Object.entries(fields);
        // Ordered by id, so a replay finds the same rows in the same order (SPEC-011 §6.3, AC-7).
        // Sorted after filtering: the matches are few, the model's rows may be many.
        return rowsOf(model)
          .filter((row) => wanted.every(([field, value]) => row[field] === value))
          .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      },
      patch: (model, ref, changes: StoreRow) => {
        const found = live(model, ref);
        if (found === undefined) return;
        write(model, { ...found.current.row, ...changes, id: found.id }, found.current.archived);
      },
      insert: (model, row) => write(model, row, false),
      // SPEC-011 §6.3: the flag and, for a model that declares it, `archivedAt` move together.
      archive: (model, ref) => {
        const found = live(model, ref);
        if (found === undefined) return;
        if (!declaresArchivedAt(model)) {
          layer.set(rowKey(model, found.id), { ...found.current, archived: true });
          return;
        }
        const archivedAt = now.toISOString();
        write(model, { ...found.current.row, archivedAt, id: found.id }, true);
      },
      unarchive: (model, ref) => {
        const found = live(model, ref);
        if (found === undefined) return;
        if (!declaresArchivedAt(model)) {
          layer.set(rowKey(model, found.id), { ...found.current, archived: false });
          return;
        }
        write(model, { ...found.current.row, archivedAt: null, id: found.id }, false);
      },
      remove: (model, ref) => {
        const found = live(model, ref);
        if (found) layer.set(rowKey(model, found.id), null);
      },
    };

    try {
      body(store);
    } catch (error) {
      failed(error);
      return undefined;
    } finally {
      // A failed mutation still read these rows: a delta to them may change nothing, but
      // tracking them costs one rebuild at most.
      for (const key of touched) dependsOn.rows.add(key);
      for (const model of searched) dependsOn.models.add(model);
    }
    return layer;
  }

  #show(key: string, row: DraftRow | undefined): void {
    const [model, id] = splitKey(key);
    const state: OverlayState = row === undefined ? undefined : row;
    this.#pool.setOverlay(model, id, state);
  }
}
