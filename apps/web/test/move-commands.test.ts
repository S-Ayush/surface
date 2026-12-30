// Keyboard moves (SPEC-020 §3.7; PLAN-020 S21) and the drag's edge scroll (§3.6).
import { positionFor } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import { edgeStep } from '../src/features/views/useBoardDrag.js';
import {
  keyboardTarget,
  selectionItems,
  setTopMoves,
  topBlock,
  topPosition,
  unchanged,
  type TopContext,
  withTopPosition,
  type MoveCells,
  type MoveDirection,
} from '../src/features/views/move-commands.js';

const rows: Record<string, readonly string[]> = { todo: ['a', 'b', 'c'], done: ['d'] };
const cells: MoveCells = {
  columns: [
    { key: 'todo', name: 'Todo' },
    { key: 'done', name: 'Done' },
  ],
  rows: (cell) => rows[cell.columnKey] ?? [],
};
const todo = { columnKey: 'todo', laneKey: null };
const anchors = (direction: MoveDirection, id: string) => {
  const target = keyboardTarget(direction, cells, todo, id);
  return target === null || target.line === null
    ? null
    : positionFor(target.rows, target.line, [id]);
};

describe('keyboard moves', () => {
  it('moves one position up or down within the group', () => {
    expect(anchors('up', 'b')).toEqual({ up: null, down: 'a' });
    expect(anchors('down', 'b')).toEqual({ up: 'c', down: null });
  });

  it('moves to the top or bottom of the group', () => {
    expect(anchors('top', 'c')).toEqual({ up: null, down: 'a' });
    expect(anchors('bottom', 'a')).toEqual({ up: 'c', down: null });
  });

  it('does nothing at an edge', () => {
    expect(anchors('up', 'a')).toBeNull();
    expect(anchors('top', 'a')).toBeNull();
    expect(anchors('down', 'c')).toBeNull();
    expect(anchors('left', 'a')).toBeNull();
  });

  it('goes to the top of the next column', () => {
    expect(keyboardTarget('right', cells, todo, 'b')).toMatchObject({
      to: { columnKey: 'done', laneKey: null },
      line: 0,
      destination: 'Done',
    });
  });

  it('knows a drop line beside the row itself changes nothing', () => {
    expect([0, 1, 2, 3].map((line) => unchanged(rows['todo'] ?? [], line, new Set(['b'])))).toEqual(
      [false, true, true, false],
    );
  });

  it('knows a block dropped where it already is changes nothing', () => {
    const list = ['a', 'b', 'c', 'd'];
    expect(unchanged(list, 1, new Set(['b', 'c']))).toBe(true);
    expect(unchanged(list, 3, new Set(['b', 'c']))).toBe(true);
    expect(unchanged(list, 4, new Set(['b', 'c']))).toBe(false);
    expect(unchanged(list, 1, new Set(['b', 'd']))).toBe(false);
  });
});

describe('the automatic top move', () => {
  it('adds the board position only while the board asks for it', () => {
    const input = { issue: 'b', priority: 1 as const };
    const stop = setTopMoves({ one: () => ({ before: 'd' }), block: () => null });
    expect(withTopPosition(input)).toEqual({ ...input, position: { before: 'd' } });
    expect(withTopPosition({ ...input, position: { after: 'a' } }).position).toEqual({
      after: 'a',
    });
    stop();
    expect(withTopPosition(input)).toBe(input);
  });
});

describe('edge scrolling', () => {
  it('scrolls only near an edge, faster the closer the pointer is', () => {
    expect(edgeStep(250, 0, 500)).toBe(0);
    expect(edgeStep(0, 0, 500)).toBeLessThan(edgeStep(40, 0, 500));
    expect(edgeStep(500, 0, 500)).toBeGreaterThan(0);
  });
});

describe('a selection (AC-31, AC-36)', () => {
  const cell = (columnKey: string, ...ids: string[]) => ({
    cell: { columnKey, laneKey: null },
    rows: ids.map((id) => ({ id, identifier: id.toUpperCase() })),
  });
  const board = [cell('bug', 'a', 'b'), cell('ui', 'b', 'c')];

  it('takes the grabbed copy of an issue shown twice, not the first', () => {
    const lead = { id: 'b', identifier: 'B', from: { columnKey: 'ui', laneKey: null } };
    const items = selectionItems(board, new Set(['a', 'b']), lead);
    expect(items.map((item) => [item.id, item.from.columnKey])).toEqual([
      ['a', 'bug'],
      ['b', 'ui'],
    ]);
  });

  it('takes every selected issue in view order, wherever it is', () => {
    const items = selectionItems(board, new Set(['c', 'a']));
    expect(items.map((item) => item.id)).toEqual(['a', 'c']);
  });
});

describe('a picker change on a manually ordered board (D16, AC-10)', () => {
  const top: TopContext = {
    grouping: 'status',
    columns: [
      {
        key: 'started',
        ref: { type: 'statusType', category: 'started' },
        ids: ['x', 'y'],
      },
    ],
    statusOf: (id) => ({
      name: id,
      category: id === 'doing' || id === 'review' ? 'started' : 'unstarted',
    }),
  };

  it('goes to the top for any status of the new category', () => {
    expect(topPosition({ issue: 'a', status: 'review' }, top)).toEqual({ before: 'x' });
    expect(topPosition({ issue: 'x', status: 'review' }, top)).toBeUndefined();
    expect(topPosition({ issue: 'a', priority: 1 }, top)).toBeUndefined();
  });

  it('moves the whole selection as one block, unchanged issues included', () => {
    const patches = [{ issue: 'b', status: 'doing' }];
    expect(topBlock(patches, ['a', 'b'], top)).toEqual([
      [
        { issue: 'a', position: { before: 'x' } },
        { issue: 'b', status: 'doing', position: { after: 'a', before: 'x' } },
      ],
    ]);
  });
});
