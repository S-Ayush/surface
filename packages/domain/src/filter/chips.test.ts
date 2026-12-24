// SPEC-021 AC-3: the grammar of §3.2 item 6, row by row (PLAN-021 S1).
import { describe, expect, it } from 'vitest';
import {
  chipsFromFilter,
  filterFromChips,
  isChipShaped,
  storedFilter,
  type Chip,
  type Filter,
} from './index.js';

const A = '00000000-0000-4000-8000-0000000000a1';
const B = '00000000-0000-4000-8000-0000000000a2';

const values = (
  field: Extract<Chip, { kind: 'values' }>['field'],
  vs: (string | number)[],
  opts: { negate?: boolean; noValue?: boolean } = {},
): Chip => ({
  kind: 'values',
  field,
  negate: opts.negate ?? false,
  noValue: opts.noValue ?? false,
  values: vs,
});

const noAssignee: Filter = { field: 'assignee', op: 'exists', value: false };

const ROWS: { name: string; chip: Chip; node: Filter }[] = [
  { name: 'F is V', chip: values('status', [A]), node: { field: 'status', op: 'eq', value: A } },
  {
    name: 'F is either of V1, V2',
    chip: values('assignee', [A, 'me']),
    node: { field: 'assignee', op: 'in', value: [A, 'me'] },
  },
  {
    name: 'F is not V',
    chip: values('priority', [0], { negate: true }),
    node: { field: 'priority', op: 'neq', value: 0 },
  },
  {
    name: 'F is not V1, V2',
    chip: values('labels', [A, B], { negate: true }),
    node: { field: 'labels', op: 'nin', value: [A, B] },
  },
  {
    name: 'No F (alone)',
    chip: values('assignee', [], { noValue: true }),
    node: noAssignee,
  },
  {
    name: 'F is either of No F, V (the or, no value first)',
    chip: values('assignee', [A], { noValue: true }),
    node: { or: [noAssignee, { field: 'assignee', op: 'eq', value: A }] },
  },
  {
    name: 'F is either of No F, V1, V2',
    chip: values('estimate', [1, 2], { noValue: true }),
    node: {
      or: [
        { field: 'estimate', op: 'exists', value: false },
        { field: 'estimate', op: 'in', value: [1, 2] },
      ],
    },
  },
  {
    name: 'F is not No F (alone)',
    chip: values('labels', [], { noValue: true, negate: true }),
    node: { field: 'labels', op: 'exists', value: true },
  },
  {
    name: 'F is not No F, V',
    chip: values('assignee', [A], { noValue: true, negate: true }),
    node: {
      and: [
        { field: 'assignee', op: 'exists', value: true },
        { field: 'assignee', op: 'neq', value: A },
      ],
    },
  },
  {
    name: 'Labels include all of L1, L2',
    chip: { kind: 'all', field: 'labels', values: [A, B] },
    node: {
      and: [
        { field: 'labels', op: 'eq', value: A },
        { field: 'labels', op: 'eq', value: B },
      ],
    },
  },
  {
    name: 'a date before D',
    chip: { kind: 'date', field: 'createdAt', op: 'before', value: '-P7D' },
    node: { field: 'createdAt', op: 'lt', value: '-P7D' },
  },
  {
    name: 'a date after D',
    chip: { kind: 'date', field: 'dueDate', op: 'after', value: 'P0D' },
    node: { field: 'dueDate', op: 'gt', value: 'P0D' },
  },
  {
    name: 'No due date',
    chip: values('dueDate', [], { noValue: true }),
    node: { field: 'dueDate', op: 'exists', value: false },
  },
  {
    name: 'Title contains T',
    chip: { kind: 'title', value: 'login' },
    node: { field: 'title', op: 'contains', value: 'login' },
  },
];

describe('chip grammar (SPEC-021 §3.2 item 6)', () => {
  it.each(ROWS)('writes "$name" as its canonical node and reads it back', ({ chip, node }) => {
    expect(filterFromChips([chip])).toEqual({ and: [node] });
    expect(chipsFromFilter({ and: [node] })).toEqual([chip]);
    expect(isChipShaped(node)).toBe(true);
  });

  it('writes chips in bar order under a root and, and no chips as no filter', () => {
    expect(filterFromChips([])).toBeUndefined();
    expect(chipsFromFilter(undefined)).toEqual([]);
    expect(chipsFromFilter({ and: [] })).toEqual([]);
    expect(storedFilter([])).toEqual({ and: [] });
    const [first, second] = ROWS;
    if (!first || !second) throw new Error('rows');
    expect(filterFromChips([second.chip, first.chip])).toEqual({ and: [second.node, first.node] });
  });

  it('shows a node that is not the canonical node of a chip as one advanced chip that keeps it', () => {
    const nodes: Filter[] = [
      { field: 'assignee', op: 'in', value: [A] }, // in with one value
      { or: [{ field: 'assignee', op: 'eq', value: A }, noAssignee] }, // values first
      { field: 'status.category', op: 'in', value: ['started'] },
      { field: 'status', op: 'exists', value: false }, // status has no "No status"
      { field: 'priority', op: 'eq', value: 'high' }, // wrong value type
      {
        or: [
          { field: 'priority', op: 'eq', value: 1 },
          { field: 'title', op: 'contains', value: 'x' },
        ],
      },
      { and: [{ field: 'labels', op: 'eq', value: A }] }, // all of one
      { or: [] },
    ];
    for (const node of nodes) {
      expect(isChipShaped(node)).toBe(false);
      expect(chipsFromFilter({ and: [node] })).toEqual([{ kind: 'advanced', filter: node }]);
    }
  });

  it('reads a bare root condition as one chip', () => {
    const [row] = ROWS;
    if (!row) throw new Error('rows');
    expect(chipsFromFilter(row.node)).toEqual([row.chip]);
    const odd: Filter = { field: 'status.category', op: 'eq', value: 'backlog' };
    expect(chipsFromFilter(odd)).toEqual([{ kind: 'advanced', filter: odd }]);
  });

  it('reads a root or as one chip: a chip-shaped root as a values chip, any other as advanced', () => {
    const row = ROWS[5];
    if (!row) throw new Error('rows');
    expect(chipsFromFilter(row.node)).toEqual([row.chip]);
    const other: Filter = {
      or: [
        { field: 'priority', op: 'eq', value: 1 },
        { field: 'priority', op: 'eq', value: 2 },
      ],
    };
    expect(chipsFromFilter(other)).toEqual([{ kind: 'advanced', filter: other }]);
    // The next write is canonical and matches the same rows.
    expect(filterFromChips(chipsFromFilter(other))).toEqual({ and: [other] });
  });

  it('leaves a chip that cannot be written yet out of the filter', () => {
    expect(filterFromChips([values('status', [])])).toBeUndefined();
    expect(filterFromChips([values('status', [], { noValue: true })])).toBeUndefined(); // no "No status"
    expect(filterFromChips([values('dueDate', [A])])).toBeUndefined();
    expect(filterFromChips([{ kind: 'all', field: 'labels', values: [] }])).toBeUndefined();
  });
});

describe('the Parent issue and Blocked chips (SPEC-030 §6)', () => {
  it('writes "No parent issue" as exists false and "is not No parent issue" as exists true', () => {
    const none = values('parent', [], { noValue: true });
    const has = values('parent', [], { noValue: true, negate: true });
    expect(filterFromChips([none])).toEqual({
      and: [{ field: 'parent', op: 'exists', value: false }],
    });
    expect(filterFromChips([has])).toEqual({
      and: [{ field: 'parent', op: 'exists', value: true }],
    });
    for (const chip of [none, has]) {
      const filter = filterFromChips([chip]);
      expect(filter === undefined ? [] : chipsFromFilter(filter)).toEqual([chip]);
    }
  });

  it('writes Blocked as eq true, and "is not Yes" as eq false, and reads both back', () => {
    const blocked = values('blocked', [], { noValue: true });
    const free = values('blocked', [], { noValue: true, negate: true });
    expect(filterFromChips([blocked])).toEqual({
      and: [{ field: 'blocked', op: 'eq', value: true }],
    });
    expect(filterFromChips([free])).toEqual({
      and: [{ field: 'blocked', op: 'eq', value: false }],
    });
    for (const chip of [blocked, free]) {
      const filter = filterFromChips([chip]);
      expect(filter === undefined ? [] : chipsFromFilter(filter)).toEqual([chip]);
    }
  });

  it('leaves a Blocked condition no chip writes as an advanced chip', () => {
    const odd: Filter = { field: 'blocked', op: 'neq', value: true };
    expect(isChipShaped(odd)).toBe(false);
    expect(chipsFromFilter(odd)).toEqual([{ kind: 'advanced', filter: odd }]);
    // Blocked takes no value, so a chip with one is not written.
    expect(filterFromChips([values('blocked', [A], { noValue: false })])).toBeUndefined();
  });
});
