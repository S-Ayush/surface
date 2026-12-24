// PLAN-021 S5 (SPEC-021 §3.6, §4.3, §6, AC-19, AC-31, E47): the inputs and optimistic updates of
// `viewPreference.set` and `.reset`. The store is a fake that holds rows parsing with the client
// model, so a row the update writes is one the client keeps. The handler makes the same choices
// (`apps/server/test/view-preference-handlers.test.ts`). NOT RUN (M2 test pause).
import { DEFAULT_VIEW_STATE } from '@surface/domain';
import { ViewPreference, VIEW_PREFERENCE_LIMIT } from '@surface/domain/model';
import { describe, expect, it } from 'vitest';
import type { OptimisticStore, StoreRow } from '../optimistic.js';
import { viewPreferenceReset, viewPreferenceSet } from './view-preference.js';

const ME = '0192f0c1-7e5a-7b3c-9d4e-000000000001';
const OTHER = '0192f0c1-7e5a-7b3c-9d4e-000000000002';
const ENG = '0192f0c1-7e5a-7b3c-9d4e-0000000000e1';
const VIEW = '0192f0c1-7e5a-7b3c-9d4e-0000000000b1';
const LABEL = '0192f0c1-7e5a-7b3c-9d4e-0000000000c1';
const NOW = new Date('2026-11-30T10:00:00.000Z');
const BOARD = { ...DEFAULT_VIEW_STATE, layout: 'board' as const };

const idOf = (n: number) => `0192f0c1-7e5a-7b3c-9d4e-${String(n).padStart(12, '0')}`;

function pref(n: number, extra: Partial<Record<string, unknown>> = {}): StoreRow {
  return {
    id: idOf(n),
    userId: ME,
    target: 'view',
    teamId: null,
    viewId: idOf(n + 5000),
    labelId: null,
    tab: null,
    display: DEFAULT_VIEW_STATE,
    createdAt: '2026-11-01T09:00:00.000Z',
    updatedAt: '2026-11-01T09:00:00.000Z',
    ...extra,
  };
}

function fakeStore(initial: readonly StoreRow[] = []) {
  const rows = new Map<string, StoreRow>();
  for (const row of initial) rows.set(String(row['id']), ViewPreference.rowSchema.parse(row));
  const known = new Map<string, Set<string>>([
    ['Team', new Set([ENG])],
    ['CustomView', new Set([VIEW])],
    ['Label', new Set([LABEL])],
  ]);
  const store: OptimisticStore = {
    now: NOW,
    neighbour: () => undefined,
    get: (model, ref) => {
      if (model === 'User') return ref === 'me' ? { id: ME } : undefined;
      if (model === 'ViewPreference') return rows.get(ref);
      // A team by key, the rest by id: what the replica resolves.
      if (model === 'Team' && ref === 'ENG') return { id: ENG };
      return known.get(model)?.has(ref) === true ? { id: ref } : undefined;
    },
    find: (model, fields) =>
      model !== 'ViewPreference'
        ? []
        : [...rows.values()]
            .filter((row) => Object.entries(fields).every(([k, v]) => row[k] === v))
            .sort((a, b) => String(a['id']).localeCompare(String(b['id']))),
    patch: (model, ref, changes) => {
      const row = rows.get(ref);
      if (model === 'ViewPreference' && row !== undefined) {
        rows.set(ref, ViewPreference.rowSchema.parse({ ...row, ...changes }));
      }
    },
    insert: (model, row) => {
      if (model === 'ViewPreference') rows.set(row.id, ViewPreference.rowSchema.parse(row));
    },
    remove: (model, ref) => {
      if (model === 'ViewPreference') rows.delete(ref);
    },
    archive: () => undefined,
    unarchive: () => undefined,
  };
  return { store, rows };
}

const set = (store: OptimisticStore, input: unknown) =>
  viewPreferenceSet.optimistic?.(store, viewPreferenceSet.input.parse(input));
const reset = (store: OptimisticStore, input: unknown) =>
  viewPreferenceReset.optimistic?.(store, viewPreferenceReset.input.parse(input));

describe('the target of viewPreference.set and .reset (SPEC-021 §6)', () => {
  const parses = (target: unknown) => viewPreferenceSet.input.safeParse({ target, display: BOARD });

  it('accepts exactly the four shapes of the spec', () => {
    expect(parses({ team: 'ENG', tab: 'backlog' }).success).toBe(true);
    expect(parses({ view: 'Open bugs' }).success).toBe(true);
    expect(parses({ myIssues: 'assigned' }).success).toBe(true);
    expect(parses({ myIssues: 'created' }).success).toBe(true);
    expect(parses({ label: 'Bug' }).success).toBe(true);
  });

  it('refuses no target, two targets, a team without its tab and a tab without a team', () => {
    expect(parses({}).success).toBe(false);
    expect(parses({ team: 'ENG' }).error?.issues.map((i) => i.path.join('.'))).toEqual([
      'target.tab',
    ]);
    expect(parses({ team: 'ENG', tab: 'all', view: 'x' }).success).toBe(false);
    expect(parses({ view: 'x', label: 'y' }).success).toBe(false);
    expect(parses({ view: 'x', tab: 'all' }).error?.issues.map((i) => i.path.join('.'))).toEqual([
      'target.tab',
    ]);
  });

  it('refuses a tab or a My issues name the spec does not list', () => {
    expect(parses({ team: 'ENG', tab: 'mine' }).success).toBe(false);
    expect(parses({ myIssues: 'subscribed' }).success).toBe(false);
    expect(parses({ myIssues: 'all' }).success).toBe(false);
  });

  it('refuses an unknown key in the target, so a typo is not read as no target', () => {
    expect(parses({ team: 'ENG', tab: 'all', extra: 1 }).success).toBe(false);
  });

  it('checks the display with ViewStateSchema and its 4 KB limit', () => {
    expect(
      viewPreferenceSet.input.safeParse({ target: { myIssues: 'assigned' }, display: {} }).success,
    ).toBe(false);
    const big = {
      ...BOARD,
      hiddenColumns: { status: Array.from({ length: 64 }, () => 'x'.repeat(100)) },
    };
    expect(
      viewPreferenceSet.input.safeParse({ target: { myIssues: 'assigned' }, display: big }).success,
    ).toBe(false);
  });

  it('answers {} and never a display (SPEC-021 §4.4 item 5)', () => {
    expect(viewPreferenceSet.output.parse({})).toEqual({});
    expect(viewPreferenceSet.output.parse({ display: BOARD })).toEqual({});
    expect(viewPreferenceReset.output.parse({ display: BOARD })).toEqual({});
  });

  it('has an input with no id, so the server alone chooses the row id', () => {
    expect(
      viewPreferenceSet.input.safeParse({
        id: idOf(1),
        target: { myIssues: 'assigned' },
        display: BOARD,
      }).success,
    ).toBe(true);
    // z.object strips an unknown top-level key; it never reaches the handler.
    expect(
      viewPreferenceSet.input.parse({
        id: idOf(1),
        target: { myIssues: 'assigned' },
        display: BOARD,
      }),
    ).not.toHaveProperty('id');
  });
});

describe('the viewPreference.set optimistic update (AC-19, AC-31, E47)', () => {
  it('makes one row for a target, and a second save changes that row', () => {
    const { store, rows } = fakeStore();
    set(store, { target: { team: 'ENG', tab: 'all' }, display: BOARD });
    expect(rows.size).toBe(1);
    const [first] = [...rows.values()];
    expect(first).toMatchObject({
      userId: ME,
      target: 'team',
      teamId: ENG,
      tab: 'all',
      viewId: null,
      labelId: null,
    });
    set(store, { target: { team: 'ENG', tab: 'all' }, display: DEFAULT_VIEW_STATE });
    expect(rows.size).toBe(1);
    expect([...rows.values()][0]).toMatchObject({ id: first?.['id'], display: DEFAULT_VIEW_STATE });
    set(store, { target: { team: 'ENG', tab: 'active' }, display: BOARD });
    expect(rows.size).toBe(2);
  });

  it('stores every target with its own columns', () => {
    const { store, rows } = fakeStore();
    set(store, { target: { view: VIEW }, display: BOARD });
    set(store, { target: { label: LABEL }, display: BOARD });
    set(store, { target: { myIssues: 'created' }, display: BOARD });
    const shape = [...rows.values()].map((r) => [r['target'], r['viewId'], r['labelId'], r['tab']]);
    expect(shape).toEqual(
      expect.arrayContaining([
        ['view', VIEW, null, null],
        ['label', null, LABEL, null],
        ['myIssues', null, null, 'created'],
      ]),
    );
  });

  it('does nothing for a target the replica cannot resolve (the server decides)', () => {
    const { store, rows } = fakeStore();
    set(store, { target: { view: 'No such view' }, display: BOARD });
    set(store, { target: { label: 'Nope' }, display: BOARD });
    expect(rows.size).toBe(0);
  });

  const full = (from: number, count: number) =>
    Array.from({ length: count }, (_, i) =>
      pref(from + i, { updatedAt: new Date(Date.UTC(2026, 10, 1, 9, i % 50)).toISOString() }),
    );

  it('deletes the oldest by updatedAt when the new row is the 501st', () => {
    const initial = full(1, VIEW_PREFERENCE_LIMIT);
    const { store, rows } = fakeStore(initial);
    // The oldest time is minute 0, shared by ids 1, 51, 101, ...: the lowest id goes.
    set(store, { target: { myIssues: 'assigned' }, display: BOARD });
    expect(rows.size).toBe(VIEW_PREFERENCE_LIMIT);
    expect(rows.has(idOf(1))).toBe(false);
    expect(rows.has(idOf(51))).toBe(true);
  });

  it('never deletes the row it saves, even when every other row is newer', () => {
    const newer = Array.from({ length: VIEW_PREFERENCE_LIMIT }, (_, i) =>
      pref(i + 1, { updatedAt: '2027-01-01T00:00:00.000Z' }),
    );
    const { store, rows } = fakeStore(newer);
    set(store, { target: { myIssues: 'assigned' }, display: BOARD });
    expect([...rows.values()].some((r) => r['target'] === 'myIssues')).toBe(true);
    expect(rows.size).toBe(VIEW_PREFERENCE_LIMIT);
  });

  it('deletes nothing when it updates a row the user already has, at the limit', () => {
    const existing = fakeStore([
      ...full(1, VIEW_PREFERENCE_LIMIT - 1),
      pref(900, { target: 'view', viewId: VIEW }),
    ]);
    set(existing.store, { target: { view: VIEW }, display: BOARD });
    expect(existing.rows.size).toBe(VIEW_PREFERENCE_LIMIT);
    expect(existing.rows.get(idOf(900))?.['display']).toEqual(BOARD);
    expect(existing.rows.has(idOf(1))).toBe(true);
  });

  it('only ever touches the actor’s own rows', () => {
    const others = full(1, 10).map((r) => ({ ...r, userId: OTHER }));
    const { store, rows } = fakeStore(others);
    set(store, { target: { myIssues: 'assigned' }, display: BOARD });
    expect(rows.size).toBe(11);
  });

  it('gives the same rows when it is rebuilt twice (SPEC-003 §8)', () => {
    const run = () => {
      const { store, rows } = fakeStore(full(1, VIEW_PREFERENCE_LIMIT));
      set(store, { target: { myIssues: 'assigned' }, display: BOARD });
      set(store, { target: { team: 'ENG', tab: 'all' }, display: BOARD });
      return JSON.stringify(
        [...rows.values()].sort((a, b) => String(a['id']).localeCompare(String(b['id']))),
      );
    };
    expect(run()).toBe(run());
  });
});

describe('the viewPreference.reset optimistic update', () => {
  it('deletes the user’s row for the target and succeeds when there is none', () => {
    const { store, rows } = fakeStore();
    set(store, { target: { team: 'ENG', tab: 'all' }, display: BOARD });
    set(store, { target: { team: 'ENG', tab: 'active' }, display: BOARD });
    reset(store, { target: { team: 'ENG', tab: 'all' } });
    expect([...rows.values()].map((r) => r['tab'])).toEqual(['active']);
    reset(store, { target: { team: 'ENG', tab: 'all' } });
    expect(rows.size).toBe(1);
  });

  it('leaves another user’s row for the same target alone', () => {
    const { store, rows } = fakeStore([
      pref(1, { userId: OTHER, target: 'myIssues', viewId: null, tab: 'assigned' }),
    ]);
    reset(store, { target: { myIssues: 'assigned' } });
    expect(rows.size).toBe(1);
  });
});
