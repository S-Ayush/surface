// PLAN-020 S18 (AC-18): where focus goes on a board. NOT RUN (M2 test pause).
import { describe, expect, it } from 'vitest';
import {
  moveHorizontal,
  moveVertical,
  resolveBoardFocus,
  type FocusLane,
} from '../src/features/views/board-focus-model.js';

const lanes: readonly FocusLane[] = [
  { collapsed: false, columns: [['a', 'b'], [], ['c']] },
  { collapsed: true, columns: [['hidden'], [], []] },
  { collapsed: false, columns: [['d'], ['e'], []] },
];

describe('board focus', () => {
  it('moves down the column and on into the next open lane', () => {
    expect(moveVertical(lanes, 'a', 1)).toBe('b');
    expect(moveVertical(lanes, 'b', 1)).toBe('d');
    expect(moveVertical(lanes, 'd', -1)).toBe('b');
  });

  it('skips empty columns and clamps to the nearest card', () => {
    expect(moveHorizontal(lanes, 'b', 1)).toBe('c');
    expect(moveHorizontal(lanes, 'c', -1)).toBe('a');
    expect(moveHorizontal(lanes, 'c', 1)).toBe('c');
  });

  it('follows a card that moved, and takes a neighbour when its card leaves', () => {
    const moved: readonly FocusLane[] = [{ collapsed: false, columns: [['b'], ['a'], ['c']] }];
    expect(resolveBoardFocus(lanes, moved, 'a')).toBe('a');
    const gone: readonly FocusLane[] = [{ collapsed: false, columns: [['b'], [], ['c']] }];
    expect(resolveBoardFocus(lanes, gone, 'a')).toBe('b');
  });
});
