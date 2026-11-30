// SPEC-021 AC-24: the builder round trips both ways and normalizeFilter is safe (PLAN-021 S1).
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { categoryOf, filterArb, ME, NOW, rowArb } from '../../test/support/filter-arbitraries.js';
import {
  builderFromFilter,
  filterFromBuilder,
  filterIssues,
  normalizeFilter,
  type Filter,
} from '../index.js';

const ctx = { now: NOW, timeZone: 'UTC', me: ME };

describe('builder (properties)', () => {
  it('writes back exactly the tree it read, for every tree (empty groups included)', () => {
    fc.assert(
      fc.property(filterArb(), (filter) => {
        expect(filterFromBuilder(builderFromFilter(filter))).toEqual(filter);
      }),
      propertyParameters({ seed: 21011, numRuns: 500 }),
    );
  });

  it('reads back exactly the rows it wrote, for every builder a tree gives', () => {
    fc.assert(
      fc.property(filterArb(), (filter) => {
        const rows = builderFromFilter(filter);
        const tree = filterFromBuilder(rows);
        expect(tree).toBeDefined();
        if (tree !== undefined) expect(builderFromFilter(tree)).toEqual(rows);
      }),
      propertyParameters({ seed: 21012, numRuns: 500 }),
    );
  });

  it('normalizes idempotently, and never changes the rows of a tree with no empty group', () => {
    fc.assert(
      fc.property(
        filterArb({ empties: false }),
        fc.array(rowArb, { maxLength: 12 }),
        (filter, rows) => {
          const once = normalizeFilter(filter);
          expect(once).toBeDefined();
          if (once === undefined) return;
          expect(normalizeFilter(once)).toEqual(once);
          expect(filterIssues(rows, once, ctx, categoryOf)).toEqual(
            filterIssues(rows, filter, ctx, categoryOf),
          );
        },
      ),
      propertyParameters({ seed: 21013, numRuns: 500 }),
    );
  });

  it('normalizes idempotently on trees with empty groups too', () => {
    fc.assert(
      fc.property(filterArb(), (filter: Filter) => {
        const once = normalizeFilter(filter);
        if (once === undefined) return;
        expect(normalizeFilter(once)).toEqual(once);
      }),
      propertyParameters({ seed: 21014, numRuns: 500 }),
    );
  });
});
