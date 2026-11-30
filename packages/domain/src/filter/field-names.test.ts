// A field name that is also a property of every object (`constructor`, `toString`, `__proto__`) is
// an unknown field like any other: a FilterError, never a TypeError (PLAN-021 S1 review).
import { describe, expect, it } from 'vitest';
import {
  decodeFilterParam,
  defineFilterFields,
  encodeFilterParam,
  FilterError,
  filterIssues,
  resolveFilter,
  resolveRelativeValues,
  type Filter,
  type FilterContext,
} from '../index.js';

const FIELDS = defineFilterFields({ title: { type: 'text' } });
const ctx: FilterContext = { now: Date.parse('2026-11-06T03:30:00Z'), timeZone: 'UTC', me: null };
const NAMES = ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf'];

function errorOf(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('expected an error');
}

describe('field names that every object has', () => {
  it.each(NAMES)('resolveFilter refuses "%s" with the FilterError of any unknown field', (name) => {
    const filter: Filter = { field: name, op: 'eq', value: 'x' };
    const error = errorOf(() => resolveFilter(filter, FIELDS, ctx));
    expect(error).toBeInstanceOf(FilterError);
    expect(error).toHaveProperty(
      'message',
      expect.stringContaining(`Unknown filter field "${name}"`),
    );
    expect(error).toHaveProperty('path', ['field']);
    // The same error as a field that does not exist at all.
    const plain = errorOf(() =>
      resolveFilter({ field: 'nope', op: 'eq', value: 'x' }, FIELDS, ctx),
    );
    expect(plain).toBeInstanceOf(FilterError);
  });

  it.each(NAMES)('refuses "%s" inside a group too', (name) => {
    const filter: Filter = { and: [{ or: [{ field: name, op: 'exists', value: true }] }] };
    expect(errorOf(() => resolveFilter(filter, FIELDS, ctx))).toBeInstanceOf(FilterError);
  });

  it.each(NAMES)('refuses "%s" in a filter decoded from a link', (name) => {
    const decoded = decodeFilterParam(
      encodeFilterParam({ and: [{ field: name, op: 'eq', value: 'x' }] }),
    );
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(errorOf(() => filterIssues([], decoded.filter, ctx, () => undefined))).toBeInstanceOf(
      FilterError,
    );
  });

  it.each(NAMES)(
    'leaves "%s" alone in resolveRelativeValues, for resolveFilter to refuse',
    (name) => {
      const filter: Filter = { field: name, op: 'lt', value: '-P1D' };
      expect(resolveRelativeValues(filter, { now: ctx.now, timeZone: 'UTC' })).toEqual(filter);
    },
  );
});
