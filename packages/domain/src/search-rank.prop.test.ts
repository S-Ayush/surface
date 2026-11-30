// PLAN-023 S5, SPEC-023 §3.4 and AC-7: `compareSearchHits` is a total order.
import fc from 'fast-check';
import { propertyParameters } from '@surface/config/properties';
import { describe, expect, it } from 'vitest';
import {
  compareSearchHits,
  type SearchBucket,
  type SearchHit,
  type SearchTier,
} from './search-rank.js';

// Small ranges so ties on every rung are common.
const hitArb: fc.Arbitrary<SearchHit> = fc.record({
  id: fc.constantFrom('a', 'b', 'c', 'd', 'e', '\u00e9'),
  exactIdentifier: fc.boolean(),
  bucket: fc.constantFrom<SearchBucket>(0, 1, 2, 3, 4),
  tier: fc.constantFrom<SearchTier>(0, 1, 2),
  score: fc.constantFrom(0, -0, 0.5, 1, 2, Number.NaN),
  updatedAt: fc.integer({ min: 0, max: 3 }),
});

const sign = (n: number): number => Math.sign(n);

/** `toBe` tells 0 from -0, so equal hits (both 0) must not be compared with it. */
const mirrored = (a: SearchHit, b: SearchHit): void => {
  // `-sign(0)` is -0 and `toBe` tells it from 0, so compare as numbers.
  expect(sign(compareSearchHits(a, b)) === -sign(compareSearchHits(b, a))).toBe(true);
};

const fixed: SearchHit = {
  id: 'x',
  exactIdentifier: false,
  bucket: 0,
  tier: 0,
  score: 1,
  updatedAt: 1,
};

describe('compareSearchHits properties', () => {
  it('is antisymmetric for two equal hits (0 against -0)', () => {
    mirrored(fixed, { ...fixed });
  });

  it('is antisymmetric, transitive and total', () => {
    fc.assert(
      fc.property(hitArb, hitArb, hitArb, (a, b, c) => {
        mirrored(a, b);
        if (compareSearchHits(a, b) <= 0 && compareSearchHits(b, c) <= 0) {
          expect(compareSearchHits(a, c)).toBeLessThanOrEqual(0);
        }
        // Equal only when every field is equal (ids decide the rest).
        if (compareSearchHits(a, b) === 0) expect(a.id).toBe(b.id);
      }),
      propertyParameters({ numRuns: 5000, seed: 230510 }),
    );
  });

  it('sorts any permutation the same way', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(hitArb, {
          selector: (hit) =>
            hit.id + hit.score + hit.updatedAt + hit.bucket + hit.tier + hit.exactIdentifier,
          maxLength: 12,
        }),
        fc.infiniteStream(fc.nat()),
        (hits, stream) => {
          const shuffled = [...hits];
          for (let i = shuffled.length - 1; i > 0; i -= 1) {
            const j = stream.next().value % (i + 1);
            const a = shuffled[i];
            const b = shuffled[j];
            if (a !== undefined && b !== undefined) [shuffled[i], shuffled[j]] = [b, a];
          }
          const key = (hit: SearchHit): string => JSON.stringify(hit);
          // Ties are only between rows with the same id and fields, so any order is the same list.
          expect([...shuffled].sort(compareSearchHits).map(key)).toEqual(
            [...hits].sort(compareSearchHits).map(key),
          );
        },
      ),
      propertyParameters({ numRuns: 1000, seed: 230511 }),
    );
  });
});
