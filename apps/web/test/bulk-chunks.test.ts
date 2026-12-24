// PLAN-022 S14, SPEC-022 §4.3 and E17: a selection is split, in view order, into operations of at
// most 250, and more than 1,000 is refused before anything is sent. Written, not run.
import { describe, expect, it } from 'vitest';
import { BULK_TOO_MANY, chunk, chunkSelection } from '../src/features/issues/bulk-chunks.js';

const ids = (n: number) => Array.from({ length: n }, (_, i) => `i${i}`);

describe('chunk', () => {
  it('keeps every id once and in order, at most 250 to a chunk', () => {
    const parts = chunk(ids(600));
    expect(parts.map((p) => p.length)).toEqual([250, 250, 100]);
    expect(parts.flat()).toEqual(ids(600));
  });

  it('gives no chunk for no ids and one chunk for 250', () => {
    expect(chunk([])).toEqual([]);
    expect(chunk(ids(250))).toHaveLength(1);
    expect(chunk(ids(251))).toHaveLength(2);
  });

  it('refuses a chunk size under one', () => {
    expect(() => chunk(ids(3), 0)).toThrow();
  });
});

describe('chunkSelection', () => {
  it('splits up to 1,000 issues into four chunks', () => {
    const split = chunkSelection(ids(1000));
    expect(split).toHaveProperty('chunks');
    if ('chunks' in split) expect(split.chunks).toHaveLength(4);
  });

  it('refuses 1,001 issues with the message of E17, sending nothing', () => {
    expect(chunkSelection(ids(1001))).toEqual({ refused: BULK_TOO_MANY });
    expect(BULK_TOO_MANY).toBe('Select at most 1,000 issues to change them together.');
  });
});
