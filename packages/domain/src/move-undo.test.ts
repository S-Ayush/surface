// PLAN-020 S3, SPEC-020 §4.3 item 11: AC-27 (the five traces, narrowing), AC-30 (pure half),
// E33, E42, E44.
import { describe, expect, it } from 'vitest';
import { fakeStore, place } from '../test/move-sim.js';
import {
  isStillPlaced,
  placedNeighbours,
  positionInverses,
  preOrderRuns,
  type InversePatch,
} from './move-undo.js';

/** Runs the pre-dispatch order `before` through the inverse of moving `moved`, as the stack does. */
function inverseOf(
  before: readonly string[],
  moved: readonly string[],
  applied: readonly string[] = moved,
  chunkSize = 250,
): InversePatch[] {
  const store = fakeStore(before);
  const rows = moved.flatMap((id) => store.get(id) ?? []);
  return positionInverses(preOrderRuns(rows, store.read), applied, chunkSize);
}

/** Applies inverse patches chunk by chunk to `forward`; `rejected` chunks fail whole. */
function undo(
  forward: readonly string[],
  patches: readonly InversePatch[],
  chunkSize = 250,
  rejected: ReadonlySet<number> = new Set(),
): string[] {
  const list = [...forward];
  patches.forEach(({ id, position }, i) => {
    if (rejected.has(Math.floor(i / chunkSize))) return;
    place(list, id, position);
  });
  return list;
}

describe('preOrderRuns', () => {
  it('groups moved issues that were consecutive among the held issues, with pred and succ', () => {
    const store = fakeStore(['A', 'S1', 'S2', 'B', 'S3', 'C']);
    const rows = ['S3', 'S1', 'S2'].flatMap((id) => store.get(id) ?? []);
    expect(preOrderRuns(rows, store.read)).toEqual([
      { pred: 'A', members: ['S1', 'S2'], succ: 'B' },
      { pred: 'B', members: ['S3'], succ: 'C' },
    ]);
  });

  it('gives null at an end of the order', () => {
    const store = fakeStore(['S1', 'A', 'S2']);
    const rows = ['S1', 'S2'].flatMap((id) => store.get(id) ?? []);
    expect(preOrderRuns(rows, store.read)).toEqual([
      { pred: null, members: ['S1'], succ: 'A' },
      { pred: 'A', members: ['S2'], succ: null },
    ]);
  });

  it('sorts by (sortOrder, id) whatever the order the moved issues come in', () => {
    const store = fakeStore(['A', 'S1', 'S2', 'B']);
    const rows = ['S2', 'S1'].flatMap((id) => store.get(id) ?? []);
    expect(preOrderRuns(rows, store.read)[0]?.members).toEqual(['S1', 'S2']);
  });
});

describe('positionInverses: the traces of AC-27', () => {
  it('(1) A S1 S2 B C, S1 and S2 moved to the end, then undone, is A S1 S2 B C again', () => {
    const before = ['A', 'S1', 'S2', 'B', 'C'];
    const inverse = inverseOf(before, ['S1', 'S2']);
    expect(inverse).toEqual([
      { id: 'S1', position: { after: 'A', before: 'B' } },
      { id: 'S2', position: { after: 'S1', before: 'B' } },
    ]);
    expect(undo(['A', 'B', 'C', 'S1', 'S2'], inverse)).toEqual(before);
  });

  it('(2) a block moved down by one place', () => {
    const before = ['A', 'S1', 'S2', 'B', 'C'];
    const inverse = inverseOf(before, ['S1', 'S2']);
    expect(undo(['A', 'B', 'S1', 'S2', 'C'], inverse)).toEqual(before);
  });

  it('(3) a block whose view order differs from the global order (P S1 Q S2 R F)', () => {
    const before = ['P', 'S1', 'Q', 'S2', 'R', 'F'];
    // The selection in view order is S2, S1; the forward put them at the end as S2 S1.
    const inverse = inverseOf(before, ['S2', 'S1']);
    expect(inverse).toEqual([
      { id: 'S1', position: { after: 'P', before: 'Q' } },
      { id: 'S2', position: { after: 'Q', before: 'R' } },
    ]);
    expect(undo(['P', 'Q', 'R', 'S2', 'S1', 'F'], inverse)).toEqual(before);
  });

  describe('(4) six issues in three chunks, A S1…S6 B moved to the end', () => {
    const before = ['A', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'B'];
    const forward = ['A', 'B', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6'];
    const inverse = inverseOf(before, ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'], undefined, 2);

    it('runs the chunks in ascending order, each later chunk starting {before: B}', () => {
      expect(inverse).toEqual([
        { id: 'S1', position: { after: 'A', before: 'B' } },
        { id: 'S2', position: { after: 'S1', before: 'B' } },
        { id: 'S3', position: { before: 'B' } },
        { id: 'S4', position: { after: 'S3', before: 'B' } },
        { id: 'S5', position: { before: 'B' } },
        { id: 'S6', position: { after: 'S5', before: 'B' } },
      ]);
      expect(undo(forward, inverse, 2)).toEqual(before);
    });

    it('with chunk 2 rejected, S3 S4 stay where the forward put them (E44)', () => {
      expect(undo(forward, inverse, 2, new Set([1]))).toEqual([
        'A',
        'S1',
        'S2',
        'S5',
        'S6',
        'B',
        'S3',
        'S4',
      ]);
    });
  });

  it('keeps {after} for the first patch of a later chunk when the run ends the order (E44)', () => {
    const inverse = inverseOf(['A', 'S1', 'S2', 'S3'], ['S1', 'S2', 'S3'], undefined, 1);
    expect(inverse).toEqual([
      { id: 'S1', position: { after: 'A' } },
      { id: 'S2', position: { after: 'S1' } },
      { id: 'S3', position: { after: 'S2' } },
    ]);
  });

  it('(5) a single move and the automatic top move', () => {
    expect(inverseOf(['A', 'S', 'B'], ['S'])).toEqual([
      { id: 'S', position: { after: 'A', before: 'B' } },
    ]);
    // D4: the issue was first; the inverse puts it back before the one that was after it.
    expect(inverseOf(['S', 'A', 'B'], ['S'])).toEqual([{ id: 'S', position: { before: 'A' } }]);
    expect(inverseOf(['A', 'B', 'S'], ['S'])).toEqual([{ id: 'S', position: { after: 'B' } }]);
    // Alone in the order: neither side, so no position.
    expect(inverseOf(['S'], ['S'])).toEqual([{ id: 'S', position: null }]);
  });
});

describe('positionInverses: narrowing (E42)', () => {
  const before = ['A', 'S1', 'S2', 'S3', 'B', 'C'];
  const all = ['S1', 'S2', 'S3'];

  it('leaves an issue that did not move alone and uses it as a before anchor', () => {
    // Forward: S1 and S3 moved to the end; S2 was skipped.
    const forward = ['A', 'S2', 'B', 'C', 'S1', 'S3'];
    const inverse = inverseOf(before, all, ['S1', 'S3']);
    expect(inverse).toEqual([
      { id: 'S1', position: { after: 'A', before: 'S2' } },
      { id: 'S3', position: { after: 'S2', before: 'B' } },
    ]);
    expect(undo(forward, inverse)).toEqual(before);
  });

  it('the first skipped', () => {
    const inverse = inverseOf(before, all, ['S2', 'S3']);
    expect(undo(['A', 'S1', 'B', 'C', 'S2', 'S3'], inverse)).toEqual(before);
    expect(inverse[0]).toEqual({ id: 'S2', position: { after: 'S1', before: 'B' } });
  });

  it('the last skipped', () => {
    const inverse = inverseOf(before, all, ['S1', 'S2']);
    expect(undo(['A', 'S3', 'B', 'C', 'S1', 'S2'], inverse)).toEqual(before);
    expect(inverse).toEqual([
      { id: 'S1', position: { after: 'A', before: 'S3' } },
      { id: 'S2', position: { after: 'S1', before: 'S3' } },
    ]);
  });

  it('gives nothing when nothing moved', () => {
    expect(inverseOf(before, all, [])).toEqual([]);
  });
});

describe('placedNeighbours and isStillPlaced (AC-30, E33)', () => {
  it('records the global neighbours, rows of other columns included', () => {
    // A and B are in one column; x1 and x2 are other columns' rows between them.
    const forward = ['A', 'ENG-42', 'x1', 'x2', 'B'];
    const store = fakeStore(forward);
    expect(placedNeighbours('ENG-42', ['ENG-42'], store.read)).toEqual({ prev: 'A', next: 'x1' });
  });

  it('skips every moved issue, so a block moved to the top records the same next for each', () => {
    const store = fakeStore(['S1', 'S2', 'F', 'G']);
    const moved = ['S1', 'S2'];
    expect(placedNeighbours('S1', moved, store.read)).toEqual({ prev: null, next: 'F' });
    expect(placedNeighbours('S2', moved, store.read)).toEqual({ prev: null, next: 'F' });
  });

  it('is unchanged when nothing moved, and when other issues arrive between the neighbours', () => {
    const placed = { prev: 'A', next: 'B' };
    const rows = (ids: string[]) => fakeStore(ids);
    expect(isStillPlaced('S', placed, rows(['A', 'S', 'B']).get)).toBe(true);
    // Another team's issues loaded, and S's own neighbours are no longer adjacent.
    expect(isStillPlaced('S', placed, rows(['A', 'o1', 'S', 'o2', 'B']).get)).toBe(true);
  });

  it('is unchanged after the keys change but the order does not (a re-space, the server key)', () => {
    const placed = { prev: 'A', next: 'B' };
    const keys = new Map([
      ['A', 'a5'],
      ['S', 'a5V3x2'],
      ['B', 'a7'],
    ]);
    const rekeyed = (id: string) => {
      const sortOrder = keys.get(id);
      return sortOrder === undefined ? null : { id, sortOrder };
    };
    expect(isStillPlaced('S', placed, rekeyed)).toBe(true);
  });

  it('is changed when the issue or a recorded neighbour moved across it', () => {
    const placed = { prev: 'A', next: 'B' };
    expect(isStillPlaced('S', placed, fakeStore(['S', 'A', 'B']).get)).toBe(false);
    expect(isStillPlaced('S', placed, fakeStore(['A', 'B', 'S']).get)).toBe(false);
    expect(isStillPlaced('S', placed, fakeStore(['B', 'A', 'S']).get)).toBe(false);
  });

  it('does not check a side that was null or whose issue is no longer held', () => {
    expect(isStillPlaced('S', { prev: null, next: 'B' }, fakeStore(['S', 'B']).get)).toBe(true);
    expect(isStillPlaced('S', { prev: 'A', next: 'B' }, fakeStore(['S', 'B']).get)).toBe(true);
    expect(isStillPlaced('S', { prev: 'A', next: null }, fakeStore(['A', 'S']).get)).toBe(true);
  });

  it('counts an issue that is not held as changed', () => {
    expect(isStillPlaced('S', { prev: null, next: null }, fakeStore(['A']).get)).toBe(false);
  });

  it('a block moved to the top: neither issue counts as changed, one moved elsewhere does', () => {
    const forward = ['S1', 'S2', 'F'];
    const moved = ['S1', 'S2'];
    const store = fakeStore(forward);
    const p1 = placedNeighbours('S1', moved, store.read);
    const p2 = placedNeighbours('S2', moved, store.read);
    expect(isStillPlaced('S1', p1, store.get)).toBe(true);
    expect(isStillPlaced('S2', p2, store.get)).toBe(true);
    // Someone moves S1 after F: it is changed; S2 is still above F.
    const later = fakeStore(['S2', 'F', 'S1']);
    expect(isStillPlaced('S1', p1, later.get)).toBe(false);
    expect(isStillPlaced('S2', p2, later.get)).toBe(true);
  });
});
