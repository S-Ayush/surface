// SPEC-021 AC-6, AC-38, AC-39; E50, E51 (PLAN-021 S1).
import { describe, expect, it } from 'vitest';
import {
  builtInFilter,
  chipsFromFilter,
  effectiveFilter,
  filterForSave,
  FILTER_LIMITS,
  FilterSchema,
  measureFilter,
  storedFilter,
  urlFilterFor,
  viewParts,
  type Chip,
  type Filter,
} from './index.js';

const priority = (n: number): Filter => ({ field: 'priority', op: 'eq', value: n });
const chipOf = (n: number): Chip => ({
  kind: 'values',
  field: 'priority',
  negate: false,
  noValue: false,
  values: [n],
});
const active = builtInFilter('active');

/** `levels` nested groups around one condition; the outermost is `root`, then they alternate. */
function chain(levels: number, root: 'and' | 'or', leaf: Filter): Filter {
  let node = leaf;
  for (let i = levels - 1; i >= 0; i--) {
    const kind = i % 2 === 0 ? root : root === 'and' ? 'or' : 'and';
    node = kind === 'and' ? { and: [node] } : { or: [node] };
  }
  return node;
}

describe('builtInFilter (SPEC-021 §3.1)', () => {
  it('has none for All issues, and the category conditions of Active and Backlog', () => {
    expect(builtInFilter('all')).toBeUndefined();
    expect(active).toEqual({ field: 'status.category', op: 'in', value: ['unstarted', 'started'] });
    expect(builtInFilter('backlog')).toEqual({
      field: 'status.category',
      op: 'eq',
      value: 'backlog',
    });
  });
});

describe('effectiveFilter and viewParts (§4.6)', () => {
  const saved: Filter = { and: [priority(1)] };

  it('shows ?filter when it is present, an empty one included, else the saved filter', () => {
    expect(effectiveFilter(saved, undefined)).toBe(saved);
    expect(effectiveFilter(saved, { and: [] })).toEqual({ and: [] });
    expect(effectiveFilter(saved, { and: [priority(2)] })).toEqual({ and: [priority(2)] });
    expect(effectiveFilter(undefined, undefined)).toBeUndefined();
  });

  it('lists the built-in filter, then the effective one, without the missing ones', () => {
    expect(viewParts(active, saved, undefined)).toEqual([active, saved]);
    expect(viewParts(active, saved, { and: [] })).toEqual([active, { and: [] }]);
    expect(viewParts(undefined, saved, undefined)).toEqual([saved]);
    expect(viewParts(active, undefined, undefined)).toEqual([active]);
    expect(viewParts(undefined, undefined, undefined)).toEqual([]);
  });
});

describe('urlFilterFor and storedFilter (AC-39, E51)', () => {
  const saved: Filter = { and: [priority(1), priority(2)] };

  it('writes nothing while the bar shows the saved filter', () => {
    expect(urlFilterFor(chipsFromFilter(saved), saved)).toBeUndefined();
    expect(urlFilterFor([], undefined)).toBeUndefined();
    expect(urlFilterFor([], { and: [] })).toBeUndefined();
    // A saved root or reads as one advanced chip, which is the same filter once canonical.
    const savedOr: Filter = { or: [priority(1), priority(2)] };
    expect(urlFilterFor(chipsFromFilter(savedOr), savedOr)).toBeUndefined();
  });

  it('removing two chips of a saved view writes the other chip, then the explicit empty filter', () => {
    expect(urlFilterFor([chipOf(2)], saved)).toEqual({ and: [priority(2)] });
    expect(urlFilterFor([], saved)).toEqual({ and: [] });
    // After a reload the bar is empty and saving stores the empty filter.
    expect(storedFilter([])).toEqual({ and: [] });
  });

  it('adding a chip to the saved two writes all three, and saving stores all three', () => {
    const three = [chipOf(1), chipOf(2), chipOf(3)];
    expect(urlFilterFor(three, saved)).toEqual({ and: [priority(1), priority(2), priority(3)] });
    expect(storedFilter(three)).toEqual({ and: [priority(1), priority(2), priority(3)] });
  });

  it('writes the chips on a view with no saved filter, and nothing for no chips', () => {
    expect(urlFilterFor([chipOf(1)], undefined)).toEqual({ and: [priority(1)] });
    expect(urlFilterFor([chipOf(1)], { and: [] })).toEqual({ and: [priority(1)] });
  });
});

describe('filterForSave (AC-6, AC-38, E50)', () => {
  const bar: Filter = { and: [priority(1)] };

  it('stores the bar alone, or an empty filter, with no built-in filter', () => {
    expect(filterForSave(undefined, bar)).toEqual({ filter: bar });
    expect(filterForSave(undefined, undefined)).toEqual({ filter: { and: [] } });
  });

  it('splices the built-in filter first into the root and, or wraps another root', () => {
    expect(filterForSave(active, bar)).toEqual({ filter: { and: [active, priority(1)] } });
    expect(filterForSave(active, undefined)).toEqual({ filter: { and: [active] } });
    const or: Filter = { or: [priority(1), priority(2)] };
    expect(filterForSave(active, or)).toEqual({ filter: { and: [active, or] } });
    expect(filterForSave(active, priority(1))).toEqual({ filter: { and: [active, priority(1)] } });
  });

  it('saves a root and at 8 levels from Active, and refuses a root or at 8 levels (E50)', () => {
    const andRoot = chain(8, 'and', priority(1));
    expect(measureFilter(andRoot).depth).toBe(FILTER_LIMITS.maxDepth);
    const saved = filterForSave(active, andRoot);
    expect(saved).toHaveProperty('filter');
    if ('filter' in saved) expect(FilterSchema.safeParse(saved.filter).success).toBe(true);

    const orRoot = chain(8, 'or', priority(1));
    expect(filterForSave(undefined, orRoot)).toEqual({ filter: orRoot });
    expect(filterForSave(active, orRoot)).toEqual({ tooLarge: 'depth' });
  });

  it('saves 200 nodes from All issues and refuses them from Active (one more node)', () => {
    const conditions = Array.from({ length: FILTER_LIMITS.maxNodes - 1 }, (_, i) =>
      priority(i % 5),
    );
    const full: Filter = { and: conditions }; // the root and + 199 = 200 nodes
    expect(measureFilter(full).nodes).toBe(FILTER_LIMITS.maxNodes);
    expect(filterForSave(undefined, full)).toEqual({ filter: full });
    expect(filterForSave(active, full)).toEqual({ tooLarge: 'nodes' });
  });
});
