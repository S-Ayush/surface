// SPEC-021 AC-2 (property part) and AC-3: the chip grammar round trips (PLAN-021 S1).
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  categoryOf,
  chipsArb,
  filterArb,
  ME,
  NOW,
  rowArb,
} from '../../test/support/filter-arbitraries.js';
import { chipsFromFilter, filterFromChips, filterIssues, type Filter } from '../index.js';

const ctx = { now: NOW, timeZone: 'UTC', me: ME };

describe('chips (properties)', () => {
  it('reads back the chips it wrote, for every chip list', () => {
    fc.assert(
      fc.property(chipsArb, (chips) => {
        expect(chipsFromFilter(filterFromChips(chips))).toEqual(chips);
      }),
      propertyParameters({ seed: 21001, numRuns: 500 }),
    );
  });

  it('writes back the same tree for every canonical tree (a root and)', () => {
    fc.assert(
      fc.property(filterArb(), (filter) => {
        const canonical: Filter = 'and' in filter ? filter : { and: [filter] };
        const written = filterFromChips(chipsFromFilter(canonical));
        // A tree whose only children can't be written (none here) would give undefined; an
        // empty root gives no filter.
        expect(written).toEqual(
          'and' in canonical && canonical.and.length === 0 ? undefined : canonical,
        );
      }),
      propertyParameters({ seed: 21002, numRuns: 500 }),
    );
  });

  it('turns any tree into a canonical one that matches the same rows', () => {
    fc.assert(
      fc.property(filterArb(), fc.array(rowArb, { maxLength: 12 }), (filter, rows) => {
        const canonical = filterFromChips(chipsFromFilter(filter)) ?? { and: [] };
        expect('and' in canonical).toBe(true);
        expect(filterIssues(rows, canonical, ctx, categoryOf)).toEqual(
          filterIssues(rows, filter, ctx, categoryOf),
        );
      }),
      propertyParameters({ seed: 21003, numRuns: 500 }),
    );
  });
});
