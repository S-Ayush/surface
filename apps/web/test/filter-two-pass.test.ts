// PLAN-021 S13, SPEC-021 §3.2 items 8 and 9: the built-in filter and the bar's filter run as two
// `filterIssues` passes and are ANDed, the completed window runs after them, an unreadable filter
// is an error (never every issue), and with no filter nothing runs. E51: the bar's filter, not the
// chips, decides what a view shows when every chip is removed.
import { completedWindowFilter, filterIssues, type Chip, type Filter } from '@surface/domain';
import { describe, expect, it, vi } from 'vitest';
import { applyFilterPasses } from '../src/features/filters/filter-eval.js';
import { buildPasses } from '../src/features/filters/filter-state.js';
import { CATEGORY_OF, CTX, ENG_DONE, ENG_REVIEW, row } from './filter-fixtures.js';

const active: Filter = { field: 'status.category', op: 'in', value: ['unstarted', 'started'] };
const priorityHigh: Chip = {
  kind: 'values',
  field: 'priority',
  negate: false,
  noValue: false,
  values: [2],
};
const ok = (parts: readonly Filter[], window?: Filter) =>
  ({ kind: 'ok', parts, ctx: CTX, ...(window === undefined ? {} : { window }) }) as const;

describe('two passes, ANDed', () => {
  const a = row({ priority: 2 });
  const b = row({ priority: 2, statusId: ENG_DONE });
  const c = row({ priority: 3 });
  const d = row({ priority: 3, statusId: ENG_REVIEW });
  const rows = [a, b, c, d];
  const barFilter: Filter = { and: [{ field: 'priority', op: 'eq', value: 2 }] };

  it('returns the rows both filters keep, in their order', () => {
    const outcome = applyFilterPasses(rows, ok([active, barFilter]), CATEGORY_OF);
    expect(outcome).toEqual({ ok: true, rows: [a] });
  });

  it('equals one pass over the combined tree', () => {
    const combined: Filter = { and: [active, barFilter] };
    expect(applyFilterPasses(rows, ok([active, barFilter]), CATEGORY_OF)).toEqual({
      ok: true,
      rows: filterIssues(rows, combined, CTX, CATEGORY_OF),
    });
  });

  it('runs each filter on its own, so no combined tree is built', () => {
    const big = (depth: number): Filter => {
      let node: Filter = { field: 'priority', op: 'eq', value: 2 };
      for (let i = 0; i < depth; i += 1) node = { and: [node] };
      return node;
    };
    // Each part is within the limit alone; the two together would be 9 levels.
    const outcome = applyFilterPasses(rows, ok([big(5), big(5)]), CATEGORY_OF);
    expect(outcome).toMatchObject({ ok: true });
  });

  it('applies the completed window after the parts', () => {
    const window: Filter = { field: 'status.category', op: 'neq', value: 'completed' };
    expect(applyFilterPasses(rows, ok([barFilter], window), CATEGORY_OF)).toEqual({
      ok: true,
      rows: [a],
    });
    // The window's own filter is `completedWindowFilter`'s: `all` has none.
    expect(completedWindowFilter('all', CTX.now)).toBeNull();
  });
});

describe('an unreadable filter is never "every issue" (AC-20)', () => {
  const rows = [row(), row()];
  const bad: Filter = { field: 'nonsense', op: 'eq', value: 1 };

  it('a pass the resolver refuses gives the error outcome', () => {
    expect(applyFilterPasses(rows, ok([bad]), CATEGORY_OF)).toEqual({ ok: false });
  });

  it('the error passes give the error outcome without reading a row', () => {
    expect(applyFilterPasses(rows, { kind: 'error' }, CATEGORY_OF)).toEqual({ ok: false });
  });

  it('rethrows anything that is not a FilterError', () => {
    const boom = vi.fn((): string => {
      throw new Error('bug');
    });
    expect(() => applyFilterPasses(rows, ok([active]), boom)).toThrow('bug');
  });
});

describe('buildPasses', () => {
  it('is undefined with no filter at all: the M1 list is untouched', () => {
    expect(buildPasses({ chips: [], ctx: CTX })).toBeUndefined();
  });

  it('holds the built-in filter and the bar’s filter as separate parts', () => {
    const passes = buildPasses({ builtIn: active, chips: [priorityHigh], ctx: CTX });
    expect(passes).toMatchObject({ kind: 'ok' });
    if (passes?.kind !== 'ok') throw new Error('no passes');
    expect(passes.parts).toHaveLength(2);
    expect(passes.parts[0]).toEqual(active);
  });

  it('the same chip twice is an AND of two identical conditions (E22)', () => {
    const rows = [row({ priority: 2 }), row({ priority: 3 })];
    const passes = buildPasses({ chips: [priorityHigh, priorityHigh], ctx: CTX });
    if (passes === undefined) throw new Error('no passes');
    const outcome = applyFilterPasses(rows, passes, CATEGORY_OF);
    expect(outcome).toEqual({ ok: true, rows: [rows[0]] });
  });

  it('one unreadable chip makes the whole result an error', () => {
    const unreadable: Chip = {
      kind: 'advanced',
      filter: { field: 'nonsense', op: 'eq', value: 1 },
    };
    expect(buildPasses({ chips: [priorityHigh, unreadable], ctx: CTX })).toEqual({ kind: 'error' });
  });

  it('E51: removing every chip of a saved filter shows the empty filter, not the saved one', () => {
    const saved: Filter = { and: [{ field: 'priority', op: 'eq', value: 2 }] };
    const rows = [row({ priority: 2 }), row({ priority: 3 })];
    const passes = buildPasses({ saved, chips: [], ctx: CTX });
    if (passes === undefined)
      throw new Error('the bar must still filter with an explicit empty filter');
    expect(passes.kind === 'ok' && passes.parts).toEqual([{ and: [] }]);
    expect(applyFilterPasses(rows, passes, CATEGORY_OF)).toEqual({ ok: true, rows });
  });

  it('chips equal to the saved filter show the saved filter', () => {
    const saved: Filter = { and: [{ field: 'priority', op: 'eq', value: 2 }] };
    const passes = buildPasses({ saved, chips: [priorityHigh], ctx: CTX });
    expect(passes).toMatchObject({ kind: 'ok', parts: [saved] });
  });
});
