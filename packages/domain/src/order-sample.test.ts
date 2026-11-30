// PLAN-020 S3, SPEC-020 §4.2: the draw never samples from only some of the keys.
import { describe, expect, it } from 'vitest';
import { MAX_RANDOM_BOUND, sampleIndexes } from './order-sample.js';

describe('sampleIndexes', () => {
  it('draws distinct ascending indexes with the bounds Floyd asks for', () => {
    const bounds: number[] = [];
    const picked = sampleIndexes(10n, 3, (bound) => {
      bounds.push(bound);
      return bound - 1;
    });
    expect(bounds).toEqual([8, 9, 10]);
    expect(picked).toEqual([7, 8, 9]);
  });

  it('accepts the largest range crypto.randomInt takes, 2^48 - 1', () => {
    const asked: number[] = [];
    const picked = sampleIndexes(BigInt(MAX_RANDOM_BOUND), 1, (bound) => {
      asked.push(bound);
      return 0;
    });
    expect(asked).toEqual([2 ** 48 - 1]);
    expect(picked).toEqual([0]);
  });

  it('throws above 2^48 - 1 instead of sampling some of the keys, and never calls the source', () => {
    const source = (): number => {
      throw new Error('source must not be called');
    };
    expect(() => sampleIndexes(BigInt(2 ** 48), 1, source)).toThrow(/Too many order keys/);
    expect(() => sampleIndexes(10n ** 30n, 5, source)).toThrow(/Too many order keys/);
  });

  it('refuses an answer outside the bound', () => {
    expect(() => sampleIndexes(5n, 1, () => 5)).toThrow(/random source/);
  });
});
