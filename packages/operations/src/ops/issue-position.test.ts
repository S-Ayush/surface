// PLAN-020 S10 (AC-12 client half, AC-13 optimistic half, E21 client half): `issue.update`'s
// `optimistic` with `position` predicts `sortOrder` between the neighbours the store holds, the
// same key on every replay, and patches `sortOrder` alone for a position-only change (no
// `updatedAt`). The store here is a plain map with a real ordered `neighbour`; the sync client's
// overlay has its own tests (`sync-client/test/overlay-order.test.ts`).
import { jitterFromId, keyBetween } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import type { OptimisticStore, StoreRow } from '../optimistic.js';
import { issueUpdate } from './issue.js';

const TEAM = '0192f0c1-7e5a-7b3c-9d4e-0000000000e1';
const NOW = new Date('2026-12-01T10:00:00.000Z');
const BEFORE_NOW = '2026-11-01T10:00:00.000Z';
const id = (n: number) => `0192f0c1-7e5a-7b3c-9d4e-00000000${String(n).padStart(4, '0')}`;

interface Store extends OptimisticStore {
  readonly rows: Map<string, StoreRow>;
  readonly patches: { id: string; changes: StoreRow }[];
}

/** Issues `1..n` with the given keys; the neighbour read is a sort of the live rows. */
function storeWith(keys: Record<number, string>, extra: Record<number, Partial<StoreRow>> = {}) {
  const rows = new Map<string, StoreRow>();
  const patches: Store['patches'] = [];
  rows.set(TEAM, { id: TEAM, key: 'ENG', estimateScale: 'off' });
  for (const [n, key] of Object.entries(keys)) {
    rows.set(id(Number(n)), {
      id: id(Number(n)),
      teamId: TEAM,
      sortOrder: key,
      title: `Issue ${n}`,
      statusId: id(900),
      priority: 0,
      assigneeId: null,
      labelIds: [],
      estimate: null,
      dueDate: null,
      archivedAt: null,
      deletedAt: null,
      updatedAt: BEFORE_NOW,
      ...extra[Number(n)],
    });
  }
  const ordered = () =>
    [...rows.values()]
      .filter((r) => typeof r['sortOrder'] === 'string' && r['archivedAt'] === null)
      .sort((a, b) =>
        String(a['sortOrder']) === String(b['sortOrder'])
          ? String(a['id']).localeCompare(String(b['id']))
          : String(a['sortOrder']) < String(b['sortOrder'])
            ? -1
            : 1,
      );
  const store: Store = {
    rows,
    patches,
    now: NOW,
    get: (_model, ref) => rows.get(ref),
    find: () => [],
    neighbour: (_model, ref, direction, skip = new Set<string>()) => {
      const list = ordered().filter((r) => !skip.has(String(r['id'])) || r['id'] === ref);
      const at = list.findIndex((r) => r['id'] === ref);
      if (at < 0) return undefined;
      return direction === 'prev' ? list[at - 1] : list[at + 1];
    },
    patch: (_model, ref, changes) => {
      patches.push({ id: ref, changes });
      const row = rows.get(ref);
      if (row) rows.set(ref, { ...row, ...changes });
    },
    insert: () => undefined,
    archive: () => undefined,
    unarchive: () => undefined,
    remove: () => undefined,
  };
  return store;
}

const run = (store: Store, input: Record<string, unknown>) =>
  issueUpdate.optimistic?.(store, issueUpdate.input.parse(input));

describe('issue.update optimistic with position', () => {
  it('places the issue between the key of `after` and the key above it', () => {
    const store = storeWith({ 1: 'a0V001', 2: 'a0V002', 3: 'a0V003' });
    run(store, { issue: id(3), position: { after: id(1) } });
    expect(store.patches).toHaveLength(1);
    expect(store.patches[0]?.changes).toEqual({
      sortOrder: keyBetween('a0V001', 'a0V002', jitterFromId(id(3))),
    });
  });

  it('places the issue between the key below `before` and its key', () => {
    const store = storeWith({ 1: 'a0V001', 2: 'a0V002', 3: 'a0V003' });
    run(store, { issue: id(1), position: { before: id(3) } });
    expect(store.patches[0]?.changes).toEqual({
      sortOrder: keyBetween('a0V002', 'a0V003', jitterFromId(id(1))),
    });
  });

  it('goes first before the first issue and last after the last one', () => {
    const first = storeWith({ 1: 'a0V001', 2: 'a0V002', 3: 'a0V003' });
    run(first, { issue: id(3), position: { before: id(1) } });
    expect(first.patches[0]?.changes).toEqual({
      sortOrder: keyBetween(null, 'a0V001', jitterFromId(id(3))),
    });
    const last = storeWith({ 1: 'a0V001', 2: 'a0V002', 3: 'a0V003' });
    run(last, { issue: id(1), position: { after: id(3) } });
    expect(last.patches[0]?.changes).toEqual({
      sortOrder: keyBetween('a0V003', null, jitterFromId(id(1))),
    });
  });

  it('skips the moved issue itself when it is the neighbour of the anchor', () => {
    const store = storeWith({ 1: 'a0V001', 2: 'a0V002', 3: 'a0V003' });
    // Issue 2 moves after issue 1: its own old slot is not the key above issue 1.
    run(store, { issue: id(2), position: { after: id(1) } });
    expect(store.patches[0]?.changes).toEqual({
      sortOrder: keyBetween('a0V001', 'a0V003', jitterFromId(id(2))),
    });
  });

  it('uses `before` as the upper bound when both are given and in order', () => {
    const store = storeWith({ 1: 'a0V001', 2: 'a0V002', 3: 'a0V003', 4: 'a0V004' });
    run(store, { issue: id(4), position: { after: id(1), before: id(3) } });
    expect(store.patches[0]?.changes).toEqual({
      sortOrder: keyBetween('a0V001', 'a0V003', jitterFromId(id(4))),
    });
  });

  it('goes directly after `after` when the neighbours are out of order (E4)', () => {
    const store = storeWith({ 1: 'a0V001', 2: 'a0V002', 3: 'a0V003', 4: 'a0V004' });
    run(store, { issue: id(4), position: { after: id(3), before: id(1) } });
    expect(store.patches[0]?.changes).toEqual({
      sortOrder: keyBetween('a0V003', null, jitterFromId(id(4))),
    });
  });

  it('predicts the same key every time it runs (an overlay rebuild)', () => {
    const keys = [1, 2, 3].map(() => {
      const store = storeWith({ 1: 'a0V001', 2: 'a0V002', 3: 'a0V003' });
      run(store, { issue: id(3), position: { after: id(1) } });
      return store.patches[0]?.changes['sortOrder'];
    });
    expect(new Set(keys).size).toBe(1);
  });

  it('leaves `updatedAt` out of a position-only change', () => {
    const store = storeWith({ 1: 'a0V001', 2: 'a0V002' });
    run(store, { issue: id(2), position: { before: id(1) } });
    expect(Object.keys(store.patches[0]?.changes ?? {})).toEqual(['sortOrder']);
    expect(store.rows.get(id(2))?.['updatedAt']).toBe(BEFORE_NOW);
  });

  it('predicts a combined edit as before, plus the key', () => {
    const store = storeWith({ 1: 'a0V001', 2: 'a0V002', 3: 'a0V003' });
    run(store, { issue: id(3), priority: 2, position: { after: id(1) } });
    expect(store.patches).toHaveLength(1);
    expect(store.patches[0]?.changes).toEqual({
      priority: 2,
      sortOrder: keyBetween('a0V001', 'a0V002', jitterFromId(id(3))),
      updatedAt: NOW.toISOString(),
    });
  });

  it('ignores a neighbour the store lacks, as the server does (E21)', () => {
    const store = storeWith({ 1: 'a0V001', 2: 'a0V002', 3: 'a0V003' });
    // `after` is unknown: only `before` counts.
    run(store, { issue: id(3), position: { after: id(77), before: id(2) } });
    expect(store.patches[0]?.changes).toEqual({
      sortOrder: keyBetween('a0V001', 'a0V002', jitterFromId(id(3))),
    });
  });

  it('predicts nothing when both neighbours are absent, and applies the rest of the edit', () => {
    const only = storeWith({ 1: 'a0V001' });
    run(only, { issue: id(1), position: { after: id(77), before: id(78) } });
    expect(only.patches).toEqual([]);
    const combined = storeWith({ 1: 'a0V001' });
    run(combined, { issue: id(1), priority: 3, position: { after: id(77) } });
    expect(combined.patches[0]?.changes).toEqual({ priority: 3, updatedAt: NOW.toISOString() });
  });

  it('predicts nothing for an issue placed next to itself (the server refuses)', () => {
    const store = storeWith({ 1: 'a0V001', 2: 'a0V002' });
    run(store, { issue: id(1), position: { after: id(1) } });
    expect(store.patches).toEqual([]);
  });

  it('predicts nothing for an archived issue (the server refuses an edit)', () => {
    const store = storeWith(
      { 1: 'a0V001', 2: 'a0V002' },
      { 2: { archivedAt: '2026-11-02T00:00:00.000Z' } },
    );
    run(store, { issue: id(2), position: { before: id(1) } });
    expect(store.patches).toEqual([]);
  });
});
