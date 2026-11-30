// PLAN-021 S2, SPEC-021 AC-12 (`resolveDisplay`): personal display, else the view's default, else
// DEFAULT_VIEW_STATE, each read with `readViewState`.
import { describe, expect, it } from 'vitest';
import { resolveDisplay } from './view-display.js';
import { DEFAULT_VIEW_STATE, readViewState } from './view-state.js';

const board = { ...DEFAULT_VIEW_STATE, layout: 'board' };
const compact = { ...DEFAULT_VIEW_STATE, showSubIssues: false };

describe('resolveDisplay (AC-12)', () => {
  it('uses the personal display first', () => {
    expect(resolveDisplay(board, compact).layout).toBe('board');
    expect(resolveDisplay(board, compact).showSubIssues).toBe(true);
  });

  it("falls back to the view's default, then to DEFAULT_VIEW_STATE", () => {
    expect(resolveDisplay(null, compact).showSubIssues).toBe(false);
    expect(resolveDisplay(undefined, undefined)).toEqual(DEFAULT_VIEW_STATE);
    expect(resolveDisplay(null, null)).toEqual(DEFAULT_VIEW_STATE);
  });

  it('degrades a broken personal display field by field, to the built-in default', () => {
    const broken = { layout: 'board', grouping: 'nonsense', hiddenColumns: 42 };
    const state = resolveDisplay(broken, compact);
    expect(state.layout).toBe('board');
    expect(state.grouping).toBe(DEFAULT_VIEW_STATE.grouping);
    // The default's showSubIssues does not leak in: the personal display is a full copy (§3.6 5).
    expect(state.showSubIssues).toBe(true);
    expect(state).toEqual(readViewState(broken));
  });

  it('ignores a value that is not an object', () => {
    expect(resolveDisplay('x', compact).showSubIssues).toBe(false);
    expect(resolveDisplay([1], 5)).toEqual(DEFAULT_VIEW_STATE);
  });

  it('returns a copy each time, so editing it never changes a default', () => {
    const first = resolveDisplay(null, null);
    first.properties.push('updatedAt');
    first.hiddenColumns['status'] = ['none'];
    expect(resolveDisplay(null, null)).toEqual(DEFAULT_VIEW_STATE);
    expect(DEFAULT_VIEW_STATE.hiddenColumns).toEqual({});
  });
});
