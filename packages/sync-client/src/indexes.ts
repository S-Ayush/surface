/**
 * Incremental secondary indexes (PLAN-002 S6): `field value → ids` for one
 * model field, kept up to date on every view change (base or overlay). Lookups
 * are reactive per value: a reaction reading `teamId = X` re-runs only when
 * rows enter or leave that bucket.
 */
import type { IAtom } from 'mobx';
import { createAtom } from 'mobx';

/** Index keys are scalar field values; `null` is a key like any other. */
export type IndexKey = string | number | boolean | null;

export function isIndexKey(value: unknown): value is IndexKey {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  );
}

class Bucket {
  readonly ids = new Set<string>();
  atom: IAtom | undefined;
}

export class FieldIndex {
  readonly #buckets = new Map<IndexKey, Bucket>();

  constructor(readonly name: string) {}

  /** Ids whose value is `key`. Reports the read to the running reaction. */
  lookup(key: IndexKey): ReadonlySet<string> {
    let bucket = this.#buckets.get(key);
    if (bucket === undefined) {
      bucket = new Bucket();
      this.#buckets.set(key, bucket);
    }
    const owner = bucket;
    const created = owner.atom === undefined;
    const atom: IAtom = (owner.atom ??= createAtom(`${this.name}=${String(key)}`, undefined, () => {
      if (owner.atom === atom) owner.atom = undefined;
      this.#dropIfEmpty(key, owner);
    }));
    // Outside a reaction MobX never unobserves an atom, so release one this call created.
    // An existing atom belongs to a live reaction and must stay.
    if (!atom.reportObserved() && created) {
      owner.atom = undefined;
      this.#dropIfEmpty(key, owner);
    }
    return owner.ids;
  }

  add(key: IndexKey, id: string): void {
    let bucket = this.#buckets.get(key);
    if (bucket === undefined) {
      bucket = new Bucket();
      this.#buckets.set(key, bucket);
    }
    bucket.ids.add(id);
    bucket.atom?.reportChanged();
  }

  remove(key: IndexKey, id: string): void {
    const bucket = this.#buckets.get(key);
    if (bucket === undefined || !bucket.ids.delete(id)) return;
    bucket.atom?.reportChanged();
    this.#dropIfEmpty(key, bucket);
  }

  /** Forget an empty, unwatched bucket, but never a newer one under the same key. */
  #dropIfEmpty(key: IndexKey, bucket: Bucket): void {
    if (this.#buckets.get(key) === bucket && bucket.ids.size === 0 && bucket.atom === undefined) {
      this.#buckets.delete(key);
    }
  }

  /** Number of distinct keys held (for tests and the inspector). */
  get size(): number {
    return this.#buckets.size;
  }
}

/**
 * Models the client keeps an ordered index for, with the string field they are ordered by
 * (PLAN-020 S10, SPEC-020 §4.2). Ties are broken by id, so the order is total and every replay
 * sees the same neighbours. Only Issue today (`sortOrder`, the global manual order).
 */
export const ORDERED_FIELDS: ReadonlyMap<string, string> = new Map([['Issue', 'sortOrder']]);

export interface OrderedEntry {
  readonly key: string;
  readonly id: string;
}

/**
 * Entries `(key, id)` in ascending order (plain string comparison, which is byte order for the
 * ASCII keys of `order-key.ts`; ids are lowercase UUIDs). A sorted array: a lookup is a binary
 * search (O(log n)); an insert or removal is a binary search plus one `splice`, a memmove that is
 * microseconds at 10,000 entries. `probes` counts the entries read, so tests can check by count,
 * not by clock, that a neighbour read does not scan.
 */
export class OrderedIndex {
  readonly #entries: OrderedEntry[] = [];
  #probes = 0;

  get size(): number {
    return this.#entries.length;
  }

  /** How many entries lookups and updates have read so far (for tests). */
  get probes(): number {
    return this.#probes;
  }

  /** Every entry in order (for tests). */
  all(): readonly OrderedEntry[] {
    return this.#entries;
  }

  static compare(aKey: string, aId: string, bKey: string, bId: string): number {
    if (aKey !== bKey) return aKey < bKey ? -1 : 1;
    if (aId !== bId) return aId < bId ? -1 : 1;
    return 0;
  }

  /** Index of the first entry not below `(key, id)`. */
  #lowerBound(key: string, id: string): number {
    let lo = 0;
    let hi = this.#entries.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const entry = this.#entries[mid];
      this.#probes += 1;
      if (entry !== undefined && OrderedIndex.compare(entry.key, entry.id, key, id) < 0) {
        lo = mid + 1;
      } else hi = mid;
    }
    return lo;
  }

  add(key: string, id: string): void {
    const at = this.#lowerBound(key, id);
    const entry = this.#entries[at];
    if (entry?.key === key && entry.id === id) return;
    this.#entries.splice(at, 0, { key, id });
  }

  remove(key: string, id: string): void {
    const at = this.#lowerBound(key, id);
    const entry = this.#entries[at];
    if (entry?.key === key && entry.id === id) this.#entries.splice(at, 1);
  }

  /**
   * The nearest entry strictly before (`'prev'`) or after (`'next'`) `(key, id)` that `accept`
   * allows, walking past the ones it refuses. A caller refuses only a bounded set (skipped ids and
   * ids another layer overrides), so the walk is short.
   */
  neighbour(
    key: string,
    id: string,
    direction: 'prev' | 'next',
    accept: (id: string) => boolean,
  ): OrderedEntry | undefined {
    const at = this.#lowerBound(key, id);
    if (direction === 'prev') {
      for (let i = at - 1; i >= 0; i--) {
        const entry = this.#entries[i];
        this.#probes += 1;
        if (entry !== undefined && accept(entry.id)) return entry;
      }
      return undefined;
    }
    const here = this.#entries[at];
    let i = here?.key === key && here.id === id ? at + 1 : at;
    for (; i < this.#entries.length; i++) {
      const entry = this.#entries[i];
      this.#probes += 1;
      if (entry !== undefined && accept(entry.id)) return entry;
    }
    return undefined;
  }
}
