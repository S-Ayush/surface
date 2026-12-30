// PLAN-021 S6 (SPEC-021 §4.5, §6): where a favorite lands.
import { describe, expect, it } from 'vitest';
import { jitterFrom } from '../order-key.js';
import { favoriteColumns, favoriteKeyBetween } from './favorite.js';

const rows = [
  { id: 'a', sortOrder: 'a0' },
  { id: 'b', sortOrder: 'a1' },
  { id: 'c', sortOrder: 'a2' },
];
const orderWith = (id: string, sortOrder: string) =>
  [...rows.filter((r) => r.id !== id), { id, sortOrder }]
    .sort((x, y) => (x.sortOrder < y.sortOrder ? -1 : 1))
    .map((r) => r.id);

describe('favoriteKeyBetween', () => {
  it.each([
    ['a new favorite goes to the end', undefined, {}, 'new', ['a', 'b', 'c', 'new']],
    ['after a neighbour', 'c', { after: 'a' }, 'c', ['a', 'c', 'b']],
    ['before a neighbour', 'c', { before: 'a' }, 'c', ['c', 'a', 'b']],
    ['with neither, to the end', 'a', {}, 'a', ['b', 'c', 'a']],
    ['with a neighbour that is gone, to the end', 'a', { after: 'zz' }, 'a', ['b', 'c', 'a']],
  ])('%s', (_name, moved, to, id, expected) => {
    expect(orderWith(id, favoriteKeyBetween(rows, moved, to, jitterFrom(0)))).toEqual(expected);
  });
});

describe('favoriteColumns', () => {
  it('tells a team from one of its tabs', () => {
    expect(favoriteColumns({ target: 'team', teamId: 't' }).tab).toBeNull();
    expect(favoriteColumns({ target: 'teamView', teamId: 't', tab: 'active' }).tab).toBe('active');
  });
});
