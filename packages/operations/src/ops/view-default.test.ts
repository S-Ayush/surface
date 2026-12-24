// PLAN-021 S8 (SPEC-021 §6, E7): the input and the optimistic update of `view.setDefaultDisplay`.
// NOT RUN (M2 test pause).
import { DEFAULT_VIEW_STATE, type ViewState } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import type { OptimisticStore, StoreRow } from '../optimistic.js';
import { viewSetDefaultDisplay } from './view.js';

const ME = '0192f0c1-7e5a-7b3c-9d4e-000000000001';
const OTHER = '0192f0c1-7e5a-7b3c-9d4e-000000000002';
const ENG = '0192f0c1-7e5a-7b3c-9d4e-0000000000e1';
const BOARD = { ...DEFAULT_VIEW_STATE, layout: 'board' as const };
const NOW = new Date('2026-12-16T10:00:00.000Z');

function fakeStore() {
  const tables = new Map<string, Map<string, StoreRow>>();
  const table = (model: string) => {
    const found = tables.get(model) ?? new Map<string, StoreRow>();
    tables.set(model, found);
    return found;
  };
  const store: OptimisticStore = {
    now: NOW,
    neighbour: () => undefined,
    get: (model, ref) => {
      if (model === 'User') return ref === 'me' ? { id: ME } : undefined;
      if (model === 'Team') return ref === 'ENG' ? { id: ENG, private: false } : undefined;
      return table(model).get(ref);
    },
    find: (model, fields) =>
      [...table(model).values()].filter((row) =>
        Object.entries(fields).every(([k, v]) => row[k] === v),
      ),
    patch: (model, ref, changes) => {
      const row = table(model).get(ref);
      if (row !== undefined) table(model).set(ref, { ...row, ...changes });
    },
    insert: (model, row) => {
      table(model).set(row.id, row);
    },
    remove: (model, ref) => {
      table(model).delete(ref);
    },
    archive: () => undefined,
    unarchive: () => undefined,
  };
  return { store, table };
}

const run = (store: OptimisticStore, display: ViewState = BOARD) =>
  viewSetDefaultDisplay.optimistic?.(
    store,
    viewSetDefaultDisplay.input.parse({ target: { team: 'ENG', tab: 'all' }, display }),
  );

describe('view.setDefaultDisplay', () => {
  it.each([
    {},
    { team: 'ENG' },
    { tab: 'all' },
    { view: 'Open bugs', tab: 'all' },
    { team: 'ENG', tab: 'all', view: 'Open bugs' },
  ])('refuses the target %j', (target) => {
    expect(viewSetDefaultDisplay.input.safeParse({ target, display: BOARD }).success).toBe(false);
  });

  it('keeps one default per team tab', () => {
    const { store, table } = fakeStore();
    run(store);
    run(store, DEFAULT_VIEW_STATE);
    const rows = [...table('ViewDefault').values()];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.['display']).toEqual(DEFAULT_VIEW_STATE);
  });

  it('removes my own display for the tab and nobody else’s (E7)', () => {
    const { store, table } = fakeStore();
    const pref = (id: string, userId: string): StoreRow => ({
      id,
      userId,
      target: 'team',
      teamId: ENG,
      viewId: null,
      labelId: null,
      tab: 'all',
    });
    table('ViewPreference').set('mine', pref('mine', ME));
    table('ViewPreference').set('theirs', pref('theirs', OTHER));
    run(store);
    expect([...table('ViewPreference').keys()]).toEqual(['theirs']);
  });
});
