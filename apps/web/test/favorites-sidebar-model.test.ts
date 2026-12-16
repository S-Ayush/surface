// PLAN-021 S19 (SPEC-021 §3.7, AC-13): what the sidebar and "Open favorite…" show for each kind of
// favorite. The pool is a fake holding only the fields `favoriteItems` reads. NOT RUN (M2 pause).
import type { SyncStore } from '@surface/sync-client';
import { describe, expect, it } from 'vitest';
import { favoriteItems } from '../src/features/favorites/favorite-items.js';

type Row = Record<string, unknown> & { id: string };

function poolOf(tables: Record<string, readonly Row[]>) {
  const rows = (model: { name: string }) => tables[model.name] ?? [];
  return {
    all: (model: { name: string }) => [...rows(model)],
    get: (model: { name: string }, id: string) => rows(model).find((row) => row.id === id),
  } as unknown as SyncStore['pool'];
}

const fav = (id: string, sortOrder: string, fields: Record<string, unknown>): Row => ({
  id,
  sortOrder,
  userId: 'me',
  issueId: null,
  viewId: null,
  teamId: null,
  labelId: null,
  targetUserId: null,
  tab: null,
  ...fields,
});

const team: Row = { id: 't1', key: 'ENG', name: 'Engineering' };
const view: Row = { id: 'v1', name: 'Open bugs', icon: null, color: null };
const issue: Row = {
  id: 'i1',
  teamId: 't1',
  number: 42,
  title: 'Fix login',
  archivedAt: null,
  deletedAt: null,
};
const names = (tables: Record<string, readonly Row[]>) =>
  favoriteItems(poolOf(tables), 'me').map((item) => item.name);

describe('favoriteItems', () => {
  it('names each kind of target, in the user’s order', () => {
    expect(
      names({
        Team: [team],
        CustomView: [view],
        Issue: [issue],
        Favorite: [
          fav('f3', 'c', { target: 'issue', issueId: 'i1' }),
          fav('f1', 'a', { target: 'team', teamId: 't1' }),
          fav('f4', 'd', { target: 'view', viewId: 'v1' }),
          fav('f2', 'b', { target: 'teamView', teamId: 't1', tab: 'active' }),
        ],
      }),
    ).toEqual(['Engineering', 'ENG Active', 'ENG-42 Fix login', 'Open bugs']);
  });

  it('leaves out a target the replica does not hold', () => {
    expect(names({ Favorite: [fav('f1', 'a', { target: 'team', teamId: 't1' })] })).toEqual([]);
  });

  it('leaves out an archived or deleted issue', () => {
    const favorite = fav('f1', 'a', { target: 'issue', issueId: 'i1' });
    const at = '2026-12-16T10:00:00.000Z';
    for (const gone of [{ archivedAt: at }, { deletedAt: at }]) {
      expect(names({ Team: [team], Issue: [{ ...issue, ...gone }], Favorite: [favorite] })).toEqual(
        [],
      );
    }
  });

  it('never lists another user’s favorites', () => {
    expect(
      names({
        Team: [team],
        Favorite: [fav('f1', 'a', { target: 'team', teamId: 't1', userId: 'someone-else' })],
      }),
    ).toEqual([]);
  });
});
