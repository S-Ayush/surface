// SPEC-021 AC-24 (builder model, normalizeFilter) and E25 (PLAN-021 S1).
import { describe, expect, it } from 'vitest';
import {
  asRootGroup,
  builderFromFilter,
  filterFromBuilder,
  normalizeFilter,
  type Filter,
} from './index.js';

const A = '00000000-0000-4000-8000-0000000000a1';
const noAssignee: Filter = { field: 'assignee', op: 'exists', value: false };
const ada: Filter = { field: 'assignee', op: 'eq', value: A };
const p1: Filter = { field: 'priority', op: 'eq', value: 1 };
const raw: Filter = { field: 'status.category', op: 'eq', value: 'backlog' };

describe('builder model (SPEC-021 §3.11)', () => {
  it('makes a chip-shaped node a condition row and any other group a group', () => {
    const tree: Filter = { and: [p1, { or: [noAssignee, ada] }, { or: [p1, raw] }, raw] };
    expect(builderFromFilter(tree)).toEqual({
      kind: 'group',
      logic: 'and',
      rows: [
        {
          kind: 'condition',
          chip: { kind: 'values', field: 'priority', negate: false, noValue: false, values: [1] },
        },
        {
          kind: 'condition',
          chip: { kind: 'values', field: 'assignee', negate: false, noValue: true, values: [A] },
        },
        {
          kind: 'group',
          logic: 'or',
          rows: [
            {
              kind: 'condition',
              chip: {
                kind: 'values',
                field: 'priority',
                negate: false,
                noValue: false,
                values: [1],
              },
            },
            { kind: 'condition', chip: { kind: 'advanced', filter: raw } },
          ],
        },
        { kind: 'condition', chip: { kind: 'advanced', filter: raw } },
      ],
    });
    expect(filterFromBuilder(builderFromFilter(tree))).toEqual(tree);
  });

  it('opens a chip-shaped root or on its root group, and wraps a bare condition for the UI', () => {
    const root: Filter = { or: [noAssignee, ada] };
    expect(builderFromFilter(root)).toMatchObject({ kind: 'group', logic: 'or' });
    expect(filterFromBuilder(builderFromFilter(root))).toEqual(root);
    const bare = builderFromFilter(p1);
    expect(bare.kind).toBe('condition');
    expect(filterFromBuilder(bare)).toEqual(p1);
    expect(asRootGroup(bare)).toEqual({ kind: 'group', logic: 'and', rows: [bare] });
  });

  it('keeps an empty group an API-written tree holds, and writes it back (E25)', () => {
    const tree: Filter = { and: [p1, { or: [] }] };
    expect(builderFromFilter(tree)).toMatchObject({
      rows: [{ kind: 'condition' }, { kind: 'group', logic: 'or', rows: [] }],
    });
    expect(filterFromBuilder(builderFromFilter(tree))).toEqual(tree);
  });

  it('leaves a condition that cannot be written yet out of its group', () => {
    const row = {
      kind: 'group',
      logic: 'and',
      rows: [
        {
          kind: 'condition',
          chip: { kind: 'values', field: 'status', negate: false, noValue: false, values: [] },
        },
        { kind: 'condition', chip: { kind: 'title', value: 'x' } },
      ],
    } as const;
    expect(filterFromBuilder(row)).toEqual({
      and: [{ field: 'title', op: 'contains', value: 'x' }],
    });
  });
});

describe('normalizeFilter (SPEC-021 §3.11 item 4)', () => {
  it('drops empty groups and replaces a one-row group by its row', () => {
    expect(normalizeFilter({ and: [p1, { or: [] }, { or: [{ and: [ada] }] }] })).toEqual({
      and: [p1, ada],
    });
    expect(normalizeFilter({ or: [{ and: [{ or: [] }] }] })).toBeUndefined();
    expect(normalizeFilter({ and: [] })).toBeUndefined();
    expect(normalizeFilter({ and: [{ or: [p1] }] })).toEqual(p1);
  });

  it('keeps a condition and a group of two or more rows unchanged', () => {
    expect(normalizeFilter(p1)).toEqual(p1);
    const tree: Filter = { or: [p1, { and: [ada, raw] }] };
    expect(normalizeFilter(tree)).toEqual(tree);
  });
});
