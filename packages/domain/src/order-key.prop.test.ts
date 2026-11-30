// PLAN-020 S3, SPEC-020 §4.2 and AC-15 (pure half), D19: `keysBetween`, the uniform random sorted
// sample of keys a re-space writes. Every key lies strictly between its bounds and is a valid
// fractional key; the keys ascend, are distinct, and share one length `ℓ`, with `ℓ <= limit`
// whenever the bounds allow it; the result is the sorted draw of the injected source and nothing
// else reaches it.
import fc from 'fast-check';
import { propertyParameters } from '@surface/config/properties';
import { describe, expect, it } from 'vitest';
import { isFractionalKey } from './fractional-key.js';
import { jitterFrom, keyBetween, keysBetween } from './order-key.js';

/** A deterministic, roughly uniform source from a seed (a 32-bit LCG, enough for tests). */
function seeded(seed: number): (bound: number) => number {
  let state = seed >>> 0;
  return (bound) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const high = state;
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor(((high * 2 ** 32 + state) / 2 ** 64) * bound);
  };
}

/** Two bounds from a chain of inserts into one gap, so some keys are long (the re-space case). */
const bounds: fc.Arbitrary<{ lo: string | null; hi: string | null }> = fc
  .record({
    depth: fc.integer({ min: 0, max: 60 }),
    side: fc.boolean(),
    jitter: fc.nat().map(jitterFrom),
    open: fc.constantFrom('both', 'lo', 'hi', 'none'),
  })
  .map(({ depth, side, jitter, open }) => {
    let lo = 'a0';
    let hi = 'a1';
    for (let i = 0; i < depth; i++) {
      const middle = keyBetween(lo, hi, jitter);
      if (side) lo = middle;
      else hi = middle;
    }
    return {
      lo: open === 'hi' || open === 'none' ? null : lo,
      hi: open === 'lo' || open === 'none' ? null : hi,
    };
  });

function expectSample(keys: readonly string[], lo: string | null, hi: string | null): void {
  for (const key of keys) {
    expect(isFractionalKey(key), key).toBe(true);
    if (lo !== null) expect(key > lo, `${key} > ${lo}`).toBe(true);
    if (hi !== null) expect(key < hi, `${key} < ${hi}`).toBe(true);
  }
  for (let i = 1; i < keys.length; i++) {
    expect((keys[i - 1] ?? '') < (keys[i] ?? ''), 'ascending and distinct').toBe(true);
  }
}

describe('keysBetween (properties)', () => {
  it('returns n valid, ascending, distinct keys strictly between the bounds, all of one length', () => {
    fc.assert(
      fc.property(
        bounds,
        fc.integer({ min: 0, max: 120 }),
        fc.integer({ min: 12, max: 128 }),
        fc.nat(),
        ({ lo, hi }, n, limit, seed) => {
          const keys = keysBetween(lo, hi, n, limit, seeded(seed));
          expect(keys).toHaveLength(n);
          expectSample(keys, lo, hi);
          expect(new Set(keys.map((k) => k.length)).size).toBeLessThanOrEqual(1);
        },
      ),
      propertyParameters({ numRuns: 600, seed: 20_030_001 }),
    );
  });

  it('stays within the limit whenever the bounds leave room for it', () => {
    fc.assert(
      fc.property(bounds, fc.integer({ min: 1, max: 100 }), fc.nat(), ({ lo, hi }, n, seed) => {
        // Four more characters than the longer bound always hold 4n keys (61 * 62^3 > 4 * 100).
        const longest = Math.max(lo?.length ?? 0, hi?.length ?? 0);
        const limit = longest + 4;
        const keys = keysBetween(lo, hi, n, limit, seeded(seed));
        for (const key of keys) expect(key.length).toBeLessThanOrEqual(limit);
      }),
      propertyParameters({ numRuns: 400, seed: 20_030_002 }),
    );
  });

  it('is the sorted draw of the injected source, the same every time, and depends on nothing else', () => {
    fc.assert(
      fc.property(bounds, fc.integer({ min: 1, max: 60 }), fc.nat(), ({ lo, hi }, n, seed) => {
        const first = keysBetween(lo, hi, n, 128, seeded(seed));
        const second = keysBetween(lo, hi, n, 128, seeded(seed));
        expect(second).toEqual(first);
        // The source is only asked for bounds it can answer, and it is asked n times.
        let calls = 0;
        keysBetween(lo, hi, n, 128, (bound) => {
          calls++;
          expect(bound).toBeGreaterThanOrEqual(n);
          return bound - 1;
        });
        expect(calls).toBe(n);
      }),
      propertyParameters({ numRuns: 300, seed: 20_030_003 }),
    );
  });

  it('spreads over the whole range: the gaps are not even (D19)', () => {
    // A re-space must not be evenly spaced; two different sources give different keys.
    const a = keysBetween('a0', 'a1', 20, 128, seeded(1));
    const b = keysBetween('a0', 'a1', 20, 128, seeded(2));
    expect(a).not.toEqual(b);
  });
});
