// SPEC-021 E50 and E51 (PLAN-021 S1 review): filterForSave exactly at and past FILTER_LIMITS, and
// the empty bar of a saved view surviving a reload.
import { describe, expect, it } from 'vitest';
import {
  builtInFilter,
  chipsFromFilter,
  decodeFilterParam,
  effectiveFilter,
  encodeFilterParam,
  filterForSave,
  filterFromChips,
  FilterSchema,
  measureFilter,
  storedFilter,
  urlFilterFor,
  type Filter,
} from './index.js';

const priority = (n: number): Filter => ({ field: 'priority', op: 'eq', value: n });
const active = builtInFilter('active');

/** `levels` nested groups around one condition; the outermost is `root`, then they alternate. */
function chain(levels: number, root: 'and' | 'or'): Filter {
  let node: Filter = priority(1);
  for (let i = levels - 1; i >= 0; i--) {
    const kind = i % 2 === 0 ? root : root === 'and' ? 'or' : 'and';
    node = kind === 'and' ? { and: [node] } : { or: [node] };
  }
  return node;
}

/** A root and of `nodes - 1` conditions: `nodes` nodes in all, one level. */
const withNodes = (nodes: number): Filter => ({
  and: Array.from({ length: nodes - 1 }, (_, i) => priority(i % 5)),
});

describe('filterForSave limits, exactly at and past FILTER_LIMITS (E50)', () => {
  it('saves 8 levels and refuses 9, from All issues and from Active (a root and)', () => {
    for (const builtIn of [undefined, active]) {
      const eight = chain(8, 'and');
      expect(measureFilter(eight).depth).toBe(8);
      const ok = filterForSave(builtIn, eight);
      expect(ok).toHaveProperty('filter');
      if ('filter' in ok) expect(FilterSchema.safeParse(ok.filter).success).toBe(true);

      const nine = chain(9, 'and');
      expect(measureFilter(nine).depth).toBe(9);
      expect(filterForSave(builtIn, nine)).toEqual({ tooLarge: 'depth' });
    }
  });

  it('wraps a root or under Active: 7 levels fit, 8 do not; from All issues 8 fit', () => {
    expect(filterForSave(active, chain(7, 'or'))).toHaveProperty('filter');
    expect(filterForSave(active, chain(8, 'or'))).toEqual({ tooLarge: 'depth' });
    expect(filterForSave(undefined, chain(8, 'or'))).toHaveProperty('filter');
    expect(filterForSave(undefined, chain(9, 'or'))).toEqual({ tooLarge: 'depth' });
  });

  it('saves 200 nodes and refuses 201 from All issues', () => {
    expect(measureFilter(withNodes(200)).nodes).toBe(200);
    expect(filterForSave(undefined, withNodes(200))).toHaveProperty('filter');
    expect(measureFilter(withNodes(201)).nodes).toBe(201);
    expect(filterForSave(undefined, withNodes(201))).toEqual({ tooLarge: 'nodes' });
  });

  it('counts the built-in condition: 199 nodes fit under Active (200 in all), 200 do not', () => {
    const fits = filterForSave(active, withNodes(199));
    expect(fits).toHaveProperty('filter');
    if ('filter' in fits) {
      expect(measureFilter(fits.filter).nodes).toBe(200);
      expect(FilterSchema.safeParse(fits.filter).success).toBe(true);
    }
    expect(filterForSave(active, withNodes(200))).toEqual({ tooLarge: 'nodes' });
  });

  it('applies the same limits to the effective filter of a saved view with the built-in filter', () => {
    // The saved filter (or ?filter over it) is the bar; a tab's built-in filter splices in.
    const saved = withNodes(199);
    expect(filterForSave(active, effectiveFilter(saved, undefined))).toHaveProperty('filter');
    expect(filterForSave(active, effectiveFilter(saved, withNodes(200)))).toEqual({
      tooLarge: 'nodes',
    });
    expect(filterForSave(active, effectiveFilter(withNodes(10), chain(9, 'and')))).toEqual({
      tooLarge: 'depth',
    });
  });
});

describe('removing every chip of a saved view, then reloading (E51)', () => {
  const saved: Filter = { and: [priority(1), priority(2)] };

  it('keeps the bar empty because urlFilterFor writes {and: []}, never nothing', () => {
    const written = urlFilterFor([], saved);
    expect(written).toEqual({ and: [] });
    // The reload reads ?filter back, and the explicit empty filter replaces the saved one.
    const reloaded = decodeFilterParam(encodeFilterParam(written ?? { and: [] }));
    expect(reloaded.ok).toBe(true);
    if (!reloaded.ok) return;
    const bar = chipsFromFilter(effectiveFilter(saved, reloaded.filter));
    expect(bar).toEqual([]);
    expect(storedFilter(bar)).toEqual({ and: [] });
  });

  it('would bring the saved chips back if filterFromChips([]) were passed instead', () => {
    expect(chipsFromFilter(effectiveFilter(saved, filterFromChips([])))).toHaveLength(2);
  });
});
