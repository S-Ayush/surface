// PLAN-021 S19 (SPEC-021 §3.7, AC-13): what the sidebar and "Open favorite…" show for each kind of
// favorite. The pool is a fake holding only the fields `favoriteItems` reads.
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

  // PLAN-034 S4 (SPEC-034 AC for favorites): a project and a cycle can be starred.
  it('names a project and a cycle, and links to their pages', () => {
    const project: Row = { id: 'p1', name: 'Launch', icon: null, color: 'blue', deletedAt: null };
    const cycles: Row[] = [
      { id: 'c1', teamId: 't1', number: 3, name: null },
      { id: 'c2', teamId: 't1', number: 4, name: 'Polish' },
    ];
    const items = favoriteItems(
      poolOf({
        Team: [team],
        Project: [project],
        Cycle: cycles,
        Favorite: [
          fav('f1', 'a', { target: 'project', projectId: 'p1', cycleId: null }),
          fav('f2', 'b', { target: 'cycle', cycleId: 'c1', projectId: null }),
          fav('f3', 'c', { target: 'cycle', cycleId: 'c2', projectId: null }),
        ],
      }),
      'me',
    );
    expect(items.map((item) => [item.kind, item.name, item.href])).toEqual([
      ['project', 'Launch', '/project/p1'],
      ['cycle', 'ENG Cycle 3', '/team/ENG/cycles/3'],
      ['cycle', 'ENG Polish', '/team/ENG/cycles/4'],
    ]);
  });

  it('leaves out a trashed project and a cycle whose team is gone', () => {
    const trashed: Row = {
      id: 'p1',
      name: 'Launch',
      icon: null,
      color: 'blue',
      deletedAt: '2026-12-16T10:00:00.000Z',
    };
    expect(
      names({
        Project: [trashed],
        Cycle: [{ id: 'c1', teamId: 't9', number: 1, name: null }],
        Favorite: [
          fav('f1', 'a', { target: 'project', projectId: 'p1' }),
          fav('f2', 'b', { target: 'cycle', cycleId: 'c1' }),
        ],
      }),
    ).toEqual([]);
  });
});

describe('favorite labels and issues the replica does not hold (§3.7 items 3 and 6)', () => {
  const tables = {
    Team: [{ id: 'ops', key: 'OPS', name: 'Ops' }],
    Label: [
      { id: 'g', name: 'Platform', color: 'blue', teamId: null, parentId: null },
      { id: 'l', name: 'Bug', color: 'red', teamId: null, parentId: 'g' },
      { id: 'private', name: 'Secret', color: 'red', teamId: 'gone', parentId: null },
    ],
    Favorite: [
      fav('f1', 'a', { target: 'label', labelId: 'l' }),
      fav('f2', 'b', { target: 'label', labelId: 'private' }),
      fav('f3', 'c', { target: 'issue', issueId: 'elsewhere' }),
    ],
  };

  it('draws a workspace label with its group and colour, and hides a team label it lost', () => {
    const items = favoriteItems(poolOf(tables), 'me');
    expect(items.map((item) => [item.name, item.href, item.color])).toEqual([
      ['Platform/Bug', '/label/l', 'red'],
    ]);
  });

  it('draws an issue from the server answer, and hides one the answer leaves out', () => {
    const summaries = new Map([['f3', { identifier: 'OPS-7', title: 'Rotate keys' }]]);
    expect(favoriteItems(poolOf(tables), 'me', summaries).map((item) => item.name)).toContain(
      'OPS-7 Rotate keys',
    );
    expect(favoriteItems(poolOf(tables), 'me', new Map())).toHaveLength(1);
  });

  it('drops an issue’s title as soon as its team is gone, whatever the last answer said', () => {
    const summaries = new Map([['f3', { identifier: 'OPS-7', title: 'Rotate keys' }]]);
    const items = favoriteItems(poolOf({ ...tables, Team: [] }), 'me', summaries);
    expect(items.map((item) => item.name)).toEqual(['Platform/Bug']);
  });
});
