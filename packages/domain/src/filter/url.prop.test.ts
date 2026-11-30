// SPEC-021 AC-5: the ?filter value round trips and decoding never throws (PLAN-021 S1).
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { filterArb } from '../../test/support/filter-arbitraries.js';
import { decodeFilterParam, encodeFilterParam, FilterSchema } from '../index.js';

describe('filter URL value (properties)', () => {
  it('decodes what it encoded, for every valid filter', () => {
    fc.assert(
      fc.property(filterArb(), (filter) => {
        expect(FilterSchema.safeParse(filter).success).toBe(true);
        expect(decodeFilterParam(encodeFilterParam(filter))).toEqual({ ok: true, filter });
      }),
      propertyParameters({ seed: 21021, numRuns: 500 }),
    );
  });

  it('keeps text of any script and emoji through the round trip', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'grapheme', maxLength: 30 }), (value) => {
        const filter = { field: 'title', op: 'contains', value } as const;
        if (!FilterSchema.safeParse(filter).success) return;
        expect(decodeFilterParam(encodeFilterParam(filter))).toEqual({ ok: true, filter });
      }),
      propertyParameters({ seed: 21022, numRuns: 300 }),
    );
  });

  it('never throws on any string, and a result is a value FilterSchema accepts', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.string({ maxLength: 60 }), fc.base64String({ maxLength: 60 })),
        (text) => {
          const result = decodeFilterParam(text);
          if (result.ok) expect(FilterSchema.safeParse(result.filter).success).toBe(true);
        },
      ),
      propertyParameters({ seed: 21023, numRuns: 500 }),
    );
  });
});
