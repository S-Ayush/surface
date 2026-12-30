import { describe, expect, it } from 'vitest';
import { afterFor } from './milestone-order.js';

const ids = ['a', 'b', 'c'];

describe('moving a milestone', () => {
  it('lands first with after null', () => {
    expect(afterFor(ids, 'c', 0)).toBeNull();
    expect(afterFor(ids, 'b', 0)).toBeNull();
  });
  it('lands behind the milestone that precedes its new place', () => {
    expect(afterFor(ids, 'a', 1)).toBe('b');
    expect(afterFor(ids, 'a', 2)).toBe('c');
    expect(afterFor(ids, 'c', 1)).toBe('a');
  });
  it('does nothing past an end, in place, or for an unknown milestone', () => {
    expect(afterFor(ids, 'a', -1)).toBeUndefined();
    expect(afterFor(ids, 'c', 3)).toBeUndefined();
    expect(afterFor(ids, 'b', 1)).toBeUndefined();
    expect(afterFor(ids, 'z', 0)).toBeUndefined();
  });
});
