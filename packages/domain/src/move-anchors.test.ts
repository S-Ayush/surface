// PLAN-020 S3, SPEC-020 §3.6 items 2 and 6, §4.2: AC-31, AC-33 (pure half), E32, E38, E39, E41.
import { describe, expect, it } from 'vitest';
import { column, place, runBlock } from '../test/move-sim.js';
import { blockPositions, positionFor } from './move-anchors.js';

describe('positionFor (AC-31)', () => {
  it('takes the nearest row above and below the line', () => {
    expect(positionFor(['a', 'b', 'c', 'd'], 2, ['x'])).toEqual({ up: 'b', down: 'c' });
    expect(positionFor(['a', 'b'], 0, [])).toEqual({ up: null, down: 'a' });
    expect(positionFor(['a', 'b'], 2, [])).toEqual({ up: 'b', down: null });
  });

  it('walks past the dragged issue and selected rows', () => {
    // The dragged issue's own row and two selected rows sit next to the line.
    const rows = ['a', 's1', 'b', 's2', 's3', 'c'];
    expect(positionFor(rows, 4, ['s1', 's2', 's3'])).toEqual({ up: 'b', down: 'c' });
    expect(positionFor(rows, 1, ['s1'])).toEqual({ up: 'a', down: 'b' });
  });

  it('never names another copy of the dragged issue (E38, Label grouping)', () => {
    // The card below the line is the dragged issue again, in another label's column.
    expect(positionFor(['a', 'x', 'x', 'b'], 1, ['x'])).toEqual({ up: 'a', down: 'b' });
    expect(positionFor(['x', 'a'], 0, ['x'])).toEqual({ up: null, down: 'a' });
  });

  it('gives null on both sides for an empty column or one holding only moved issues (E39)', () => {
    expect(positionFor([], 0, ['x'])).toEqual({ up: null, down: null });
    expect(positionFor(['x', 'y'], 1, ['x', 'y'])).toEqual({ up: null, down: null });
  });

  it('throws for a line that is not a whole number or is out of range', () => {
    expect(() => positionFor(['a', 'b'], 3, [])).toThrow(/Drop line/);
    expect(() => positionFor(['a', 'b'], -1, [])).toThrow(/Drop line/);
    expect(() => positionFor(['a', 'b'], 0.5, [])).toThrow(/Drop line/);
    expect(() => positionFor(['a', 'b'], Number.NaN, [])).toThrow(/Drop line/);
    expect(() => positionFor([], 1, [])).toThrow(/Drop line/);
    expect(positionFor([], 0, [])).toEqual({ up: null, down: null });
  });
});

describe('the fake server the block tests use', () => {
  it('honours `before`: a wrong one is caught, because the slot is bounded by it', () => {
    // "After A, before B" puts the issue between them, wherever the gap's slot falls.
    const low = ['A', 'x', 'y', 'B'];
    place(low, 'S', { after: 'A', before: 'B' }, () => 0);
    expect(low).toEqual(['A', 'S', 'x', 'y', 'B']);
    const high = ['A', 'x', 'y', 'B'];
    place(high, 'S', { after: 'A', before: 'B' }, (bound) => bound - 1);
    expect(high).toEqual(['A', 'x', 'y', 'S', 'B']);
    // A `before` that names x instead of B would stop S above y: the highest slot differs.
    const wrong = ['A', 'x', 'y', 'B'];
    place(wrong, 'S', { after: 'A', before: 'x' }, (bound) => bound - 1);
    expect(wrong).not.toEqual(high);
    // With `before` above `after` (lo >= hi) it goes directly after A.
    const crossed = ['B', 'x', 'A'];
    place(crossed, 'S', { after: 'A', before: 'B' }, (bound) => bound - 1);
    expect(crossed).toEqual(['B', 'x', 'A', 'S']);
  });
});

describe('blockPositions (§3.6 item 6)', () => {
  const ids = ['s1', 's2', 's3', 's4', 's5'];

  it('(a) with a down anchor: view order, later chunks start {before: down} alone', () => {
    const chunks = blockPositions(ids, { up: 'u', down: 'd' }, 2);
    expect(chunks.map((c) => c.index)).toEqual([0, 1, 2]);
    expect(chunks.flatMap((c) => c.patches)).toEqual([
      { id: 's1', position: { after: 'u', before: 'd' } },
      { id: 's2', position: { after: 's1', before: 'd' } },
      { id: 's3', position: { before: 'd' } },
      { id: 's4', position: { after: 's3', before: 'd' } },
      { id: 's5', position: { before: 'd' } },
    ]);
  });

  it('(a) without up, chunk 1 starts {before: down}', () => {
    const [first] = blockPositions(ids, { up: null, down: 'd' }, 3);
    expect(first?.patches[0]).toEqual({ id: 's1', position: { before: 'd' } });
    expect(first?.patches[1]).toEqual({ id: 's2', position: { after: 's1', before: 'd' } });
  });

  it('(b) with only up: reverse chunk order, each chunk starts {after: up}', () => {
    const chunks = blockPositions(ids, { up: 'u', down: null }, 2);
    expect(chunks.map((c) => c.index)).toEqual([2, 1, 0]);
    expect(chunks.map((c) => c.patches)).toEqual([
      [{ id: 's5', position: { after: 'u' } }],
      [
        { id: 's3', position: { after: 'u' } },
        { id: 's4', position: { after: 's3' } },
      ],
      [
        { id: 's1', position: { after: 'u' } },
        { id: 's2', position: { after: 's1' } },
      ],
    ]);
  });

  it('(c) with neither: the first issue keeps its key, reverse order, later chunks after it (E39)', () => {
    const chunks = blockPositions(ids, { up: null, down: null }, 2);
    expect(chunks.map((c) => c.index)).toEqual([2, 1, 0]);
    expect(chunks.map((c) => c.patches)).toEqual([
      [{ id: 's5', position: { after: 's1' } }],
      [
        { id: 's3', position: { after: 's1' } },
        { id: 's4', position: { after: 's3' } },
      ],
      [
        { id: 's1', position: null },
        { id: 's2', position: { after: 's1' } },
      ],
    ]);
  });

  it('puts a selection that fits one chunk in one chunk, and nothing in none (E32)', () => {
    const one = blockPositions(['a', 'b', 'c', 'd', 'e'], { up: null, down: 'f' }, 250);
    expect(one).toHaveLength(1);
    expect(blockPositions([], { up: 'u', down: 'd' }, 250)).toEqual([]);
    expect(() => blockPositions(['a'], { up: null, down: null }, 0)).toThrow(/Chunk size/);
  });
});

// AC-33: 600 issues in chunks of 250, 250 and 100, a hidden row H and an other-column row Z just
// above `down` in the global order. Each case is a test of the final order of the column.
describe('a block of 600 issues (AC-33, E41)', () => {
  const ids = Array.from({ length: 600 }, (_, i) => `s${i + 1}`);
  const range = (from: number, to: number): string[] => ids.slice(from - 1, to);
  const patterns = [
    {
      name: 'every chunk applied',
      options: {},
      expected: ids,
    },
    {
      name: 'chunk 1 rejected whole',
      options: { rejected: new Set([0]) },
      expected: range(251, 600),
    },
    {
      name: 'the last issue of chunk 1 skipped',
      options: { skipped: new Set(['s250']) },
      expected: [...range(1, 249), ...range(251, 600)],
    },
    {
      name: 'all of chunk 2 skipped',
      options: { skipped: new Set(range(251, 500)) },
      expected: [...range(1, 250), ...range(501, 600)],
    },
  ];

  for (const withHidden of [true, false]) {
    const tag = withHidden ? 'with a hidden row' : 'without one';
    // The block starts in another column, at the front of the global order.
    const front = ['o1', ...ids];

    describe(`with a down anchor, ${tag}`, () => {
      const start = [...front, 'up', 'Z', ...(withHidden ? ['H'] : []), 'down', 'tail'];
      for (const { name, options, expected } of patterns) {
        it(`${name}: the column reads the applied issues directly above down`, () => {
          const run = runBlock(start, ids, { up: 'up', down: 'down' }, 250, options);
          const members = new Set(['up', 'down', ...run.applied]);
          expect(column(run.list, members)).toEqual(['up', ...expected, 'down']);
          // Chunk 2's first patch is {before: down}, whatever happened to chunk 1.
          expect(run.dispatched[1]?.patches[0]).toEqual({
            id: 's251',
            position: { before: 'down' },
          });
        });
      }
    });

    describe(`with no down anchor (only up), ${tag}`, () => {
      const start = [...front, 'up', 'Z', ...(withHidden ? ['H'] : [])];
      for (const { name, options, expected } of patterns) {
        it(`${name}: chunks in reverse order each land directly after up`, () => {
          const run = runBlock(start, ids, { up: 'up', down: null }, 250, options);
          const members = new Set(['up', ...run.applied]);
          expect(column(run.list, members)).toEqual(['up', ...expected]);
          expect(run.dispatched.map((c) => c.index)).toEqual([2, 1, 0]);
          for (const chunk of run.dispatched) {
            expect(chunk.patches[0]?.position).toEqual({ after: 'up' });
          }
        });
      }
    });

    describe(`in an empty column, ${tag}`, () => {
      // S1 keeps its key, so it stays at the front; everything lands after it.
      const start = [...front, 'Z', ...(withHidden ? ['H'] : []), 'tail'];
      for (const { name, options, expected } of patterns) {
        it(`${name}: chunks in reverse order each land directly after the first issue`, () => {
          const run = runBlock(start, ids, { up: null, down: null }, 250, options);
          expect(column(run.list, new Set(run.applied))).toEqual(expected);
          expect(run.dispatched.map((c) => c.index)).toEqual([2, 1, 0]);
          expect(run.dispatched[0]?.patches[0]).toEqual({ id: 's501', position: { after: 's1' } });
        });
      }
    });
  }

  it('names no issue of an earlier chunk in any patch of a later one', () => {
    for (const anchors of [
      { up: 'up', down: 'down' },
      { up: 'up', down: null },
      { up: null, down: 'down' },
      { up: null, down: null },
    ]) {
      const chunkOf = new Map(ids.map((id, i) => [id, Math.floor(i / 250)]));
      for (const chunk of blockPositions(ids, anchors, 250)) {
        for (const { position } of chunk.patches) {
          for (const named of [position?.after, position?.before]) {
            if (named === undefined) continue;
            const namedChunk = chunkOf.get(named);
            // Unmoved anchors and the block's own earlier issues in the same chunk only; the
            // empty column's first issue is the one exception, and it keeps its key.
            if (named === 's1' && anchors.up === null && anchors.down === null) continue;
            if (namedChunk !== undefined) expect(namedChunk).toBe(chunk.index);
          }
        }
      }
    }
  });

  it('puts the stated limit on a skipped first issue in an empty column: parts in order, nothing lost', () => {
    const start = ['o1', ...ids, 'Z', 'tail'];
    const run = runBlock(start, ids, { up: null, down: null }, 250, { skipped: new Set(['s1']) });
    const placed = column(run.list, new Set(run.applied));
    expect([...placed].sort()).toEqual([...ids.slice(1)].sort());
    // S2…S250 stay together in order, as do S251…S600.
    expect(placed.filter((id) => ids.indexOf(id) < 250)).toEqual(ids.slice(1, 250));
    expect(placed.filter((id) => ids.indexOf(id) >= 250)).toEqual(ids.slice(250));
  });
});
