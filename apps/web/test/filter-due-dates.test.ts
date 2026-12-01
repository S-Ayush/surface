// PLAN-021 S13, SPEC-021 §3.2 item 4 (the user's choice for now, 2026-12-01; Linear not checked):
// every relative due-date and instant-date choice, and every pair reached by switching before and
// after, with a fixed today. The names are exact about the days: the boundary day is never in.
// The expected days are worked out here from the dates with the platform's own date arithmetic,
// not from the code under test. (Not run yet: tests are paused until the end of M2.)
import {
  chipsFromFilter,
  FilterSchema,
  filterFromChips,
  filterIssues,
  nodeFromChip,
  type Chip,
} from '@surface/domain';
import { describe, expect, it } from 'vitest';
import {
  DUE_DATE_CHOICES,
  INSTANT_DATE_CHOICES,
  chipText,
  relativeDateName,
  selectedDateChoice,
  toggleOperator,
} from '../src/features/filters/filter-values.js';
import { CATEGORY_OF, LOOKUPS, ME, row } from './filter-fixtures.js';

const ctxFor = (today: string) =>
  ({ now: Date.parse(`${today}T12:00:00Z`), timeZone: 'UTC', me: ME }) as const;

/** `day` plus `n` days, as `YYYY-MM-DD`, by the platform's calendar. */
function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y ?? 0, (m ?? 1) - 1, (d ?? 1) + n)).toISOString().slice(0, 10);
}

const due = (op: 'before' | 'after', value: string): Chip => ({
  kind: 'date',
  field: 'dueDate',
  op,
  value,
});

/** The expected matches: the days strictly before (or after) `today + days`, by string order. */
function expectedDays(today: string, op: 'before' | 'after', days: number, all: string[]) {
  const boundary = addDays(today, days);
  return all.filter((d) => (op === 'before' ? d < boundary : d > boundary)).sort();
}

// ---- Which days each (operator, value) matches ----

const TODAYS = [
  '2026-12-01', // the day the user decided
  '2026-12-31', // the end of a year: tomorrow is 2027-01-01
  '2027-03-01', // after a 28-day February
  '2028-03-01', // after a 29-day February
  '2026-05-31', // a 31-day month
  '2026-06-30', // a 30-day month
];

const PAIRS: { op: 'before' | 'after'; value: string; days: number }[] = [
  { op: 'before', value: 'P0D', days: 0 },
  { op: 'after', value: 'P0D', days: 0 },
  { op: 'before', value: 'P1D', days: 1 },
  { op: 'after', value: 'P1D', days: 1 },
  { op: 'before', value: 'P1W', days: 7 },
  { op: 'after', value: 'P1W', days: 7 },
  { op: 'before', value: '-P1W', days: -7 },
  { op: 'after', value: '-P1W', days: -7 },
  { op: 'before', value: '-P1D', days: -1 },
  { op: 'after', value: '-P1D', days: -1 },
];

describe('which days each relative due date matches', () => {
  for (const today of TODAYS) {
    it(`matches the days the boundary leaves out and in, with today ${today}`, () => {
      for (const pair of PAIRS) {
        // The day before, on and after the boundary, two days either side, a week either side.
        const boundary = addDays(today, pair.days);
        const days = [-8, -7, -2, -1, 0, 1, 2, 7, 8].map((n) => addDays(boundary, n));
        const rows = days.map((dueDate) => row({ dueDate }));
        const withNone = [...rows, row({ dueDate: null })];
        const node = nodeFromChip(due(pair.op, pair.value));
        if (node === undefined) throw new Error('no filter');
        const got = filterIssues(withNone, node, ctxFor(today), CATEGORY_OF)
          .map((r) => r.dueDate)
          .sort();
        expect(got, `${pair.op} ${pair.value} on ${today}`).toEqual(
          expectedDays(today, pair.op, pair.days, days),
        );
        // An issue with no due date matches no before/after (it is "No due date").
        expect(got).not.toContain(null);
      }
    });
  }

  it('with today 2026-12-01, lists the days each named choice includes', () => {
    const days = [
      '2026-11-24',
      '2026-11-25',
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
      '2026-12-07',
      '2026-12-08',
    ];
    const rows = days.map((dueDate) => row({ dueDate }));
    const matched = (chip: Chip) => {
      const node = nodeFromChip(chip);
      if (node === undefined) throw new Error('no filter');
      return filterIssues(rows, node, ctxFor('2026-12-01'), CATEGORY_OF).map((r) => r.dueDate);
    };
    expect(matched(due('before', 'P0D'))).toEqual(['2026-11-24', '2026-11-25', '2026-11-30']);
    expect(matched(due('before', 'P1D'))).toEqual([
      '2026-11-24',
      '2026-11-25',
      '2026-11-30',
      '2026-12-01',
    ]);
    expect(matched(due('after', 'P0D'))).toEqual(['2026-12-02', '2026-12-07', '2026-12-08']);
    expect(matched(due('before', 'P1W'))).toEqual([
      '2026-11-24',
      '2026-11-25',
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
      '2026-12-07',
    ]);
    expect(matched(due('after', '-P1W'))).toEqual([
      '2026-11-25',
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
      '2026-12-07',
      '2026-12-08',
    ]);
  });

  it('"No due date" matches only issues without one', () => {
    const chip: Chip = {
      kind: 'values',
      field: 'dueDate',
      values: [],
      noValue: true,
      negate: false,
    };
    const none = row({ dueDate: null });
    const node = nodeFromChip(chip);
    if (node === undefined) throw new Error('no filter');
    expect(
      filterIssues([none, row({ dueDate: '2026-12-01' })], node, ctxFor('2026-12-01'), CATEGORY_OF),
    ).toEqual([none]);
  });

  it('"after" changed to Overdue matches only overdue issues', () => {
    const overdue = DUE_DATE_CHOICES.find((c) => c.id === 'overdue');
    if (overdue === undefined) throw new Error('no Overdue choice');
    // The chip was "after today" (`gt P0D`); the menu's choice brings its own operator.
    const edited = due(overdue.op, overdue.value);
    expect(edited).toMatchObject({ op: 'before', value: 'P0D' });
    const late = row({ dueDate: '2026-11-30' });
    const rows = [late, row({ dueDate: '2026-12-01' }), row({ dueDate: '2026-12-02' }), row()];
    const node = nodeFromChip(edited);
    if (node === undefined) throw new Error('no filter');
    expect(filterIssues(rows, node, ctxFor('2026-12-01'), CATEGORY_OF)).toEqual([late]);
  });
});

// ---- Names ----

const NAMES: ['before' | 'after', string, string][] = [
  ['before', 'P0D', 'overdue'],
  ['before', 'P1D', 'today or earlier'],
  ['after', 'P0D', 'after today'],
  ['after', 'P1D', 'after tomorrow'],
  ['before', 'P1W', 'before 1 week from now'],
  ['after', 'P1W', 'after 1 week from now'],
  ['after', '-P1W', 'after 1 week ago'],
  ['before', '-P1W', 'before 1 week ago'],
  ['before', '-P1D', 'before yesterday'],
  ['after', '-P1D', 'after yesterday'],
  ['before', 'P3D', 'before 3 days from now'],
  ['after', '-P2W', 'after 2 weeks ago'],
  ['before', 'P2W', 'before 2 weeks from now'],
  ['after', 'P1M', 'after P1M'],
];

describe('the names of relative due dates', () => {
  for (const [op, value, name] of NAMES) {
    it(`${op} ${value} is "${name}", on the menu's and the chip's side alike`, () => {
      expect(relativeDateName('dueDate', op, value)).toBe(name);
      const text = chipText(due(op, value), LOOKUPS);
      // One phrase across two parts: "Due date | is | overdue". Nothing reads "before before …".
      expect(text).toMatchObject({
        property: 'Due date',
        operator: 'is',
        values: name,
        name: `Due date is ${name}`,
        unknown: false,
      });
      expect(`${text.operator} ${text.values}`).not.toMatch(/before before|after after/);
    });
  }

  it('the menu says the same words in sentence case', () => {
    expect(DUE_DATE_CHOICES.map((c) => c.label)).toEqual([
      'Overdue',
      'Today or earlier',
      'After today',
      'Before 1 week from now',
      'After 1 week ago',
    ]);
    for (const choice of [...DUE_DATE_CHOICES, ...INSTANT_DATE_CHOICES]) {
      expect(choice.label).toMatch(/^[A-Z][a-z0-9 ]*$/);
    }
  });

  it('every choice is its own name: label = sentence case of the chip it builds', () => {
    for (const choice of DUE_DATE_CHOICES) {
      const text = chipText(due(choice.op, choice.value), LOOKUPS);
      expect(choice.label.toLowerCase()).toBe(text.values);
    }
  });

  it('is the same after saving and loading, a link and JSON', () => {
    for (const [op, value] of NAMES.map(([o, v]) => [o, v] as const)) {
      const chip = due(op, value);
      const filter = filterFromChips([chip]);
      const back = chipsFromFilter(
        filter === undefined ? undefined : FilterSchema.parse(JSON.parse(JSON.stringify(filter))),
      );
      expect(back).toEqual([chip]);
      expect(chipText(back[0] ?? chip, LOOKUPS).name).toBe(chipText(chip, LOOKUPS).name);
    }
  });

  it('switching the operator swaps before and after, and the name follows', () => {
    const overdue = due('before', 'P0D');
    const switched = toggleOperator(overdue);
    expect(switched).toEqual(due('after', 'P0D'));
    expect(chipText(switched, LOOKUPS).values).toBe('after today');
    expect(toggleOperator(switched)).toEqual(overdue);
  });

  it('a calendar day keeps before / after in the operator part and shows the day', () => {
    const text = chipText(due('before', '2026-12-24'), LOOKUPS);
    expect(text).toMatchObject({ operator: 'before', values: '2026-12-24' });
    expect(text.name).toBe('Due date before 2026-12-24');
  });
});

describe('the other relative dates (created, updated, started, completed, canceled)', () => {
  const instant = (op: 'before' | 'after', value: string): Chip => ({
    kind: 'date',
    field: 'createdAt',
    op,
    value,
  });

  it('are named from the operator and the value, like due dates', () => {
    expect(INSTANT_DATE_CHOICES.map((c) => c.label)).toEqual([
      'After 1 day ago',
      'After 3 days ago',
      'After 1 week ago',
      'After 2 weeks ago',
      'After 30 days ago',
      'After 90 days ago',
      'After 182 days ago',
      'After 365 days ago',
    ]);
    expect(chipText(instant('after', '-P1W'), LOOKUPS).name).toBe(
      'Created date is after 1 week ago',
    );
    expect(chipText(instant('before', '-P1D'), LOOKUPS).values).toBe('before 1 day ago');
    expect(chipText(instant('after', 'P0D'), LOOKUPS).values).toBe('after now');
  });

  it('each matches the instants after its boundary and not the boundary', () => {
    const now = Date.parse('2026-12-01T12:00:00Z');
    const ctx = { now, timeZone: 'UTC', me: ME } as const;
    const day = 86_400_000;
    for (const choice of INSTANT_DATE_CHOICES) {
      const n =
        Number(/-P(\d+)([DW])/.exec(choice.value)?.[1]) * (choice.value.endsWith('W') ? 7 : 1);
      const boundary = now - n * day;
      const mk = (offset: number) => row({ createdAt: new Date(boundary + offset).toISOString() });
      const before = mk(-1000);
      const on = mk(0);
      const after = mk(1000);
      const node = nodeFromChip({
        kind: 'date',
        field: 'createdAt',
        op: choice.op,
        value: choice.value,
      });
      if (node === undefined) throw new Error('no filter');
      expect(filterIssues([before, on, after], node, ctx, CATEGORY_OF)).toEqual([after]);
    }
  });
});

describe('which choice shows as selected, by operator and value', () => {
  it('picks the choice with the same operator and the same value', () => {
    expect(selectedDateChoice('dueDate', due('before', 'P0D'))).toBe('overdue');
    expect(selectedDateChoice('dueDate', due('before', 'P1D'))).toBe('today-or-earlier');
    expect(selectedDateChoice('dueDate', due('after', 'P0D'))).toBe('after-today');
    expect(selectedDateChoice('dueDate', due('before', 'P1W'))).toBe('before-1-week-from-now');
    expect(selectedDateChoice('dueDate', due('after', '-P1W'))).toBe('after-1-week-ago');
  });

  it('picks none for a switched pair, a custom date or another property', () => {
    expect(selectedDateChoice('dueDate', due('after', 'P1D'))).toBeNull();
    expect(selectedDateChoice('dueDate', due('after', 'P1W'))).toBeNull();
    expect(selectedDateChoice('dueDate', due('before', '-P1W'))).toBeNull();
    expect(selectedDateChoice('dueDate', due('before', '2026-12-24'))).toBeNull();
    expect(selectedDateChoice('createdAt', due('before', 'P0D'))).toBeNull();
    expect(selectedDateChoice('dueDate', undefined)).toBeNull();
  });
});
