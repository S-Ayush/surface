// PLAN-021 S13: what each due-date choice of the filter menu matches in the real filter engine, for
// no due date, yesterday, today, tomorrow, a week before and a week after. These check what each
// saved filter selects, not that its menu name is right: the choices are an open question for the
// user (SPEC-021 §3.2 item 4, "Overdue (before today), Today, Tomorrow, In 1 week, 1 week ago").
// (Not run yet: tests are paused until the end of M2.)
import { filterIssues, nodeFromChip, type Chip } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import { DUE_DATE_CHOICES } from '../src/features/filters/filter-values.js';
import { CATEGORY_OF, CTX, row } from './filter-fixtures.js';

// CTX.now is 2026-11-30 12:00 UTC, in the UTC zone: today is 2026-11-30.
const DAYS = {
  none: null,
  weekBefore: '2026-11-23',
  yesterday: '2026-11-29',
  today: '2026-11-30',
  tomorrow: '2026-12-01',
  weekAfter: '2026-12-07',
} as const;

const rows = Object.entries(DAYS).map(([name, dueDate]) => ({ name, ...row({ dueDate }) }));

function matched(chip: Chip): string[] {
  const node = nodeFromChip(chip);
  if (node === undefined) throw new Error('the chip builds no filter');
  return filterIssues(rows, node, CTX, CATEGORY_OF)
    .map((r) => r.name)
    .sort();
}

function choice(id: string): Chip {
  const found = DUE_DATE_CHOICES.find((c) => c.id === id);
  if (found === undefined) throw new Error(`no due date choice ${id}`);
  return { kind: 'date', field: 'dueDate', op: found.op, value: found.value };
}

describe('what the due-date choices match', () => {
  it('"No due date" matches only issues without one', () => {
    const chip: Chip = {
      kind: 'values',
      field: 'dueDate',
      values: [],
      noValue: true,
      negate: false,
    };
    expect(matched(chip)).toEqual(['none']);
  });

  it('Overdue matches the days before today (yesterday and a week before), not today', () => {
    expect(matched(choice('overdue'))).toEqual(['weekBefore', 'yesterday']);
  });

  it('Today, as built (before tomorrow), matches today and every earlier day', () => {
    expect(matched(choice('today'))).toEqual(['today', 'weekBefore', 'yesterday']);
  });

  it('Tomorrow, as built (after today), matches tomorrow and every later day', () => {
    expect(matched(choice('tomorrow'))).toEqual(['tomorrow', 'weekAfter']);
  });

  it('In 1 week matches the days before a week from today', () => {
    expect(matched(choice('in-1-week'))).toEqual(['today', 'tomorrow', 'weekBefore', 'yesterday']);
  });

  it('1 week ago matches the days after the day a week back', () => {
    expect(matched(choice('1-week-ago'))).toEqual(['today', 'tomorrow', 'weekAfter', 'yesterday']);
  });

  it('never matches an issue with no due date, for any dated choice', () => {
    for (const { id } of DUE_DATE_CHOICES) expect(matched(choice(id))).not.toContain('none');
  });

  it('the engine itself can say "only today" (eq P0D), which no chip can write', () => {
    const only = filterIssues(
      rows,
      { field: 'dueDate', op: 'eq', value: 'P0D' },
      CTX,
      CATEGORY_OF,
    ).map((r) => r.name);
    expect(only).toEqual(['today']);
    expect(nodeFromChip({ kind: 'date', field: 'dueDate', op: 'before', value: 'P0D' })).toEqual({
      field: 'dueDate',
      op: 'lt',
      value: 'P0D',
    });
  });
});
