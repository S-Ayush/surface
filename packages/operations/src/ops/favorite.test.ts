// PLAN-021 S6 (SPEC-021 §3.7, §6, AC-19, E9): the inputs and optimistic updates of the favorite
// operations. The store is a fake whose rows parse with the client model. NOT RUN (M2 test pause).
import { OptimisticRefusal } from '../optimistic.js';
import type { OptimisticStore, StoreRow } from '../optimistic.js';
import { FAVORITE_LIMIT, FAVORITE_LIMIT_MESSAGE, Favorite } from '@surface/domain/model';
import { describe, expect, it } from 'vitest';
import { favoriteAdd, favoriteRemove, favoriteReorder } from './favorite.js';

const ME = '0192f0c1-7e5a-7b3c-9d4e-000000000001';
const OTHER = '0192f0c1-7e5a-7b3c-9d4e-000000000002';
const NOW = new Date('2026-12-16T10:00:00.000Z');
const idOf = (n: number) => `0192f0c1-7e5a-7b3c-9d4e-${String(n).padStart(12, '0')}`;

function fakeStore() {
  const rows = new Map<string, StoreRow>();
  const store: OptimisticStore = {
    now: NOW,
    neighbour: () => undefined,
    get: (model, ref) => {
      if (model === 'User') return ref === 'me' ? { id: ME } : undefined;
      if (model === 'Favorite') return rows.get(ref);
      // Every team id is one the replica holds.
      return model === 'Team' ? { id: ref } : undefined;
    },
    find: (model, fields) =>
      model !== 'Favorite'
        ? []
        : [...rows.values()].filter((row) =>
            Object.entries(fields).every(([key, value]) => row[key] === value),
          ),
    patch: (model, ref, changes) => {
      const row = rows.get(ref);
      if (model === 'Favorite' && row !== undefined) {
        rows.set(ref, Favorite.rowSchema.parse({ ...row, ...changes }));
      }
    },
    insert: (model, row) => {
      if (model === 'Favorite') rows.set(row.id, Favorite.rowSchema.parse(row));
    },
    remove: (model, ref) => {
      if (model === 'Favorite') rows.delete(ref);
    },
    archive: () => undefined,
    unarchive: () => undefined,
  };
  return { store, rows };
}

const add = (store: OptimisticStore, n: number, team = idOf(n + 5000)) =>
  favoriteAdd.optimistic?.(store, favoriteAdd.input.parse({ id: idOf(n), target: { team } }));
const inOrder = (rows: Map<string, StoreRow>) =>
  [...rows.values()]
    .sort((a, b) => (String(a['sortOrder']) < String(b['sortOrder']) ? -1 : 1))
    .map((row) => row['id']);

describe('favorite inputs', () => {
  it('takes exactly one target', () => {
    const parses = (target: unknown) => favoriteAdd.input.safeParse({ target }).success;
    expect(parses({ team: 'ENG' })).toBe(true);
    expect(parses({})).toBe(false);
    expect(parses({ team: 'ENG', issue: 'ENG-42' })).toBe(false);
  });

  it('removes by target or by id, not both and not neither', () => {
    const parses = (input: unknown) => favoriteRemove.input.safeParse(input).success;
    expect(parses({ target: { team: 'ENG' } })).toBe(true);
    expect(parses({ favorite: idOf(1) })).toBe(true);
    expect(parses({})).toBe(false);
    expect(parses({ target: { team: 'ENG' }, favorite: idOf(1) })).toBe(false);
  });
});

describe('favorite optimistic updates', () => {
  it('adds at the end of the list', () => {
    const { store, rows } = fakeStore();
    add(store, 1);
    add(store, 2);
    expect(inOrder(rows)).toEqual([idOf(1), idOf(2)]);
  });

  it('writes nothing for a target that is already a favorite', () => {
    const { store, rows } = fakeStore();
    add(store, 1, idOf(9001));
    add(store, 2, idOf(9001));
    expect([...rows.keys()]).toEqual([idOf(1)]);
  });

  it('refuses the favorite over the limit', () => {
    const { store, rows } = fakeStore();
    for (let n = 1; n <= FAVORITE_LIMIT; n += 1) add(store, n);
    expect(() => add(store, FAVORITE_LIMIT + 1)).toThrow(OptimisticRefusal);
    expect(() => add(store, FAVORITE_LIMIT + 1)).toThrow(FAVORITE_LIMIT_MESSAGE);
    expect(rows.size).toBe(FAVORITE_LIMIT);
  });

  it('removes by target and by id', () => {
    const { store, rows } = fakeStore();
    add(store, 1, idOf(9001));
    add(store, 2, idOf(9002));
    favoriteRemove.optimistic?.(
      store,
      favoriteRemove.input.parse({ target: { team: idOf(9001) } }),
    );
    expect([...rows.keys()]).toEqual([idOf(2)]);
    favoriteRemove.optimistic?.(store, favoriteRemove.input.parse({ favorite: idOf(2) }));
    expect(rows.size).toBe(0);
  });

  it('leaves another user’s row alone', () => {
    const { store, rows } = fakeStore();
    add(store, 1);
    store.patch('Favorite', idOf(1), { userId: OTHER });
    favoriteRemove.optimistic?.(store, favoriteRemove.input.parse({ favorite: idOf(1) }));
    expect(rows.size).toBe(1);
  });

  it('moves a favorite before and after another', () => {
    const { store, rows } = fakeStore();
    for (const n of [1, 2, 3]) add(store, n);
    const move = (input: unknown) =>
      favoriteReorder.optimistic?.(store, favoriteReorder.input.parse(input));
    move({ favorite: idOf(3), before: idOf(1) });
    expect(inOrder(rows)).toEqual([idOf(3), idOf(1), idOf(2)]);
    move({ favorite: idOf(3), after: idOf(1) });
    expect(inOrder(rows)).toEqual([idOf(1), idOf(3), idOf(2)]);
  });
});
