// PLAN-022 S13 (SPEC-022 §3.1, AC-1 to AC-3; E18, E44): the selection model. (Not run yet: tests
// are paused until the end of M2.)
import { describe, expect, it } from 'vitest';
import {
  NO_SELECTION,
  extendTo,
  rangeTo,
  retain,
  selectAll,
  selectGroup,
  toggle,
  type SelectableRow,
} from '../src/features/issues/selection.js';

const row = (rowKey: string, issueId = rowKey): SelectableRow => ({ rowKey, issueId });
const [a, b, c, d] = [row('a'), row('b'), row('c'), row('d')];
const all = [a, b, c, d];

describe('selection', () => {
  it('toggles an issue in and out, and the row becomes the anchor', () => {
    const on = toggle(NO_SELECTION, all, b);
    expect(on).toEqual({ ids: ['b'], anchor: 'b' });
    expect(toggle(on, all, b)).toEqual({ ids: [], anchor: 'b' });
  });

  it('keeps ids in view order whatever order they were picked in', () => {
    expect(toggle(toggle(NO_SELECTION, all, d), all, a).ids).toEqual(['a', 'd']);
  });

  it('a range runs either way and includes both ends', () => {
    expect(rangeTo(all, 'c', 'a')).toEqual(['a', 'b', 'c']);
  });

  it('a range skips rows that are not visible', () => {
    expect(rangeTo([a, c, d], 'a', 'c')).toEqual(['a', 'c']);
  });

  it('a range over two copies of an issue selects it once (E44)', () => {
    const rows = [row('bug#a', 'a'), row('bug#b', 'b'), row('web#a', 'a')];
    expect(rangeTo(rows, 'bug#a', 'web#a')).toEqual(['a', 'b']);
  });

  it('extending without an anchor starts at the fallback row', () => {
    expect(extendTo(NO_SELECTION, all, all, 'c', 'b')).toEqual({ ids: ['b', 'c'], anchor: 'b' });
  });

  it('select all includes rows of collapsed groups (E18)', () => {
    expect(selectAll(NO_SELECTION, all).ids).toEqual(['a', 'b', 'c', 'd']);
  });

  it('select group adds to what is selected', () => {
    expect(selectGroup(toggle(NO_SELECTION, all, a), all, [c, d]).ids).toEqual(['a', 'c', 'd']);
  });

  it('retain drops exactly the issues that left, and keeps identity when none did', () => {
    const state = selectAll(NO_SELECTION, all);
    expect(retain(state, all)).toBe(state);
    expect(retain(state, [a, d]).ids).toEqual(['a', 'd']);
  });
});
