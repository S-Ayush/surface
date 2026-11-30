// PLAN-021 S13, AC-3 (operators): the operator button toggles is ↔ is not and before ↔ after, and
// the words are Linear's (SPEC-021 §3.2 items 4 and 5). Every toggled chip stays canonical and
// matches the complementary rows under `filterIssues`.
import { filterFromChips, filterIssues, type Chip } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import {
  canToggleOperator,
  chipText,
  toggleOperator,
  valuesOperator,
} from '../src/features/filters/filter-values.js';
import { BUG, CATEGORY_OF, CTX, LOOKUPS, PERF, row } from './filter-fixtures.js';

const priority = (values: number[], negate = false): Chip => ({
  kind: 'values',
  field: 'priority',
  negate,
  noValue: false,
  values,
});

describe('the words of each operator', () => {
  it('is, is either of, is not, is not either of', () => {
    expect(valuesOperator('status', false, 1)).toBe('is');
    expect(valuesOperator('status', false, 2)).toBe('is either of');
    expect(valuesOperator('status', true, 1)).toBe('is not');
    expect(valuesOperator('status', true, 2)).toBe('is not either of');
  });

  it('labels: includes, includes any of, does not include, includes neither of', () => {
    expect(valuesOperator('labels', false, 1)).toBe('includes');
    expect(valuesOperator('labels', false, 3)).toBe('includes any of');
    expect(valuesOperator('labels', true, 1)).toBe('does not include');
    expect(valuesOperator('labels', true, 3)).toBe('includes neither of');
  });

  it('two values turn "is" into "is either of" in the chip text', () => {
    expect(chipText(priority([2]), LOOKUPS).operator).toBe('is');
    expect(chipText(priority([1, 2]), LOOKUPS).operator).toBe('is either of');
  });
});

describe('clicking the operator', () => {
  it('toggles is ↔ is not', () => {
    const once = toggleOperator(priority([2]));
    expect(once).toMatchObject({ negate: true });
    expect(toggleOperator(once)).toEqual(priority([2]));
  });

  it('with several values toggles is either of ↔ is not either of', () => {
    expect(chipText(toggleOperator(priority([1, 2])), LOOKUPS).operator).toBe('is not either of');
  });

  it('toggles before ↔ after on a date chip', () => {
    const date: Chip = { kind: 'date', field: 'createdAt', op: 'after', value: '-P1W' };
    expect(toggleOperator(date)).toEqual({ ...date, op: 'before' });
    expect(toggleOperator(toggleOperator(date))).toEqual(date);
  });

  it('"includes all of" becomes "includes neither of" on the same labels', () => {
    const all: Chip = { kind: 'all', field: 'labels', values: [BUG, PERF] };
    expect(toggleOperator(all)).toEqual({
      kind: 'values',
      field: 'labels',
      negate: true,
      noValue: false,
      values: [BUG, PERF],
    });
  });

  it('does nothing for a title or an Advanced filter chip', () => {
    const title: Chip = { kind: 'title', value: 'login' };
    const advanced: Chip = { kind: 'advanced', filter: { or: [] } };
    expect(toggleOperator(title)).toBe(title);
    expect(toggleOperator(advanced)).toBe(advanced);
    expect(canToggleOperator(title)).toBe(false);
    expect(canToggleOperator(advanced)).toBe(false);
    expect(canToggleOperator(priority([2]))).toBe(true);
  });

  it('is exactly the complement under filterIssues', () => {
    const rows = [row({ priority: 1 }), row({ priority: 2 }), row({ priority: 3 })];
    const chip = priority([2]);
    const run = (c: Chip) => {
      const filter = filterFromChips([c]);
      if (filter === undefined) throw new Error('no filter');
      return filterIssues(rows, filter, CTX, CATEGORY_OF);
    };
    const is = run(chip);
    const isNot = run(toggleOperator(chip));
    expect(is).toHaveLength(1);
    expect(isNot).toHaveLength(2);
    expect([...is, ...isNot].sort((a, b) => Number(a.number) - Number(b.number))).toEqual(rows);
  });
});
