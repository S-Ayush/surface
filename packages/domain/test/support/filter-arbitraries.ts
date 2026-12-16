// Shared generators of the SPEC-021 S1 property tests: chips, Filter trees over the Issue
// fields (chip-shaped nodes included, so the grammar's rows are hit) and replica rows.
import fc from 'fast-check';
import {
  DATE_CHIP_FIELDS,
  ISSUE_FILTER_FIELDS,
  isChipShaped,
  nodeFromChip,
  OPS_BY_TYPE,
  STATUS_CATEGORIES,
  type Chip,
  type Filter,
  type FilterCondition,
  type IssueFilterRow,
} from '../../src/index.js';

export const ME = '00000000-0000-4000-8000-0000000000a1';
export const IDS = [
  ME,
  '00000000-0000-4000-8000-0000000000a2',
  '00000000-0000-4000-8000-0000000000a3',
  '00000000-0000-4000-8000-0000000000b1',
  '00000000-0000-4000-8000-0000000000b2',
] as const;
export const STATUS_IDS = [IDS[3], IDS[4]] as const;
export const NOW = Date.parse('2026-11-06T03:30:00.000Z');

const pick = <T>(values: readonly T[]) => fc.constantFrom(...values);
const idArb = fc.oneof(pick(IDS), fc.constant('me'));
// `-0` is left out: JSON turns it into `0`, which `toEqual` tells apart.
const numberArb = fc.integer({ min: 0, max: 5 });

export const DAY_VALUES = ['2026-11-05', '2026-11-06', '2026-11-07', '-P1D', 'P0D', 'P1D', 'P2W'];
export const INSTANT_VALUES = [
  '2026-11-05T23:59:59.999Z',
  '2026-11-06T00:00:00.000Z',
  '2026-11-06T03:30:00.000Z',
  '2026-11-06T09:00:00+05:30',
  '-P1D',
  '-PT90M',
  'P0D',
  '-P14D',
];

const valueSets: Record<string, fc.Arbitrary<string | number>> = {
  status: idArb,
  priority: numberArb,
  assignee: idArb,
  creator: idArb,
  labels: idArb,
  estimate: numberArb,
  team: idArb,
};
const VALUES_FIELDS = [
  'status',
  'priority',
  'assignee',
  'creator',
  'labels',
  'estimate',
  'team',
] as const;

function valueSet(field: string): fc.Arbitrary<string | number> {
  return valueSets[field] ?? idArb;
}

const NO_VALUE_FIELDS = ['assignee', 'labels', 'estimate'] as const;

/** Any node outside the chip grammar: a leaf the chips don't cover, or an odd group. */
export const advancedNodeArb: fc.Arbitrary<Filter> = fc
  .oneof(
    fc.constantFrom<Filter>(
      { field: 'status.category', op: 'in', value: ['unstarted', 'started'] },
      { field: 'status.category', op: 'eq', value: 'backlog' },
      { field: 'archivedAt', op: 'exists', value: false },
      { field: 'assignee', op: 'in', value: [IDS[1]] },
      { field: 'priority', op: 'eq', value: 'high' },
      { and: [] },
      { or: [] },
    ),
    fc
      .array(
        fc.constantFrom<Filter>(
          { field: 'priority', op: 'eq', value: 1 },
          { field: 'assignee', op: 'eq', value: 'me' },
          { field: 'labels', op: 'exists', value: false },
          { field: 'title', op: 'contains', value: 'bug' },
        ),
        { minLength: 1, maxLength: 3 },
      )
      .map((or) => ({ or })),
  )
  .filter((node) => !isChipShaped(node));

/** Every valid chip: the rows of SPEC-021 §3.2 item 6's table, and `advanced`. */
export const chipArb: fc.Arbitrary<Chip> = fc.oneof(
  // F is / is either of / is not … (the fields that take values)
  pick(VALUES_FIELDS).chain((field) =>
    fc.record({
      kind: fc.constant('values' as const),
      field: fc.constant(field),
      negate: fc.boolean(),
      noValue: fc.constant(false),
      values: fc.array(valueSet(field), { minLength: 1, maxLength: 4 }),
    }),
  ),
  // No F, is not No F, and either of / not either of with values
  pick(NO_VALUE_FIELDS).chain((field) =>
    fc.record({
      kind: fc.constant('values' as const),
      field: fc.constant(field),
      negate: fc.boolean(),
      noValue: fc.constant(true),
      values: fc.array(valueSet(field), { maxLength: 3 }),
    }),
  ),
  fc.record({
    kind: fc.constant('values' as const),
    field: fc.constant('dueDate' as const),
    negate: fc.boolean(),
    noValue: fc.constant(true),
    values: fc.constant([]),
  }),
  fc.record({
    kind: fc.constant('all' as const),
    field: fc.constant('labels' as const),
    values: fc.array(pick(IDS), { minLength: 2, maxLength: 4 }),
  }),
  pick(DATE_CHIP_FIELDS).chain((field) =>
    fc.record({
      kind: fc.constant('date' as const),
      field: fc.constant(field),
      op: pick(['before', 'after'] as const),
      value: field === 'dueDate' ? pick(DAY_VALUES) : pick(INSTANT_VALUES),
    }),
  ),
  fc.record({ kind: fc.constant('title' as const), value: fc.string({ maxLength: 8 }) }),
  advancedNodeArb.map((filter) => ({ kind: 'advanced' as const, filter })),
);

export const chipsArb = fc.array(chipArb, { maxLength: 6 });

/** A condition on an Issue field, valid for `resolveFilter` (dates and ids drawn from small pools). */
export const conditionArb: fc.Arbitrary<FilterCondition> = pick(
  Object.keys(ISSUE_FILTER_FIELDS) as (keyof typeof ISSUE_FILTER_FIELDS)[],
).chain((field) => {
  const def = ISSUE_FILTER_FIELDS[field];
  const scalar: fc.Arbitrary<string | number | boolean> = (() => {
    switch (def.type) {
      case 'boolean':
        return fc.boolean();
      case 'text':
        return pick(['bug', 'Bug', 'fix', '']);
      case 'enum':
        return pick(STATUS_CATEGORIES);
      case 'number':
        return numberArb;
      case 'instant':
        return pick(INSTANT_VALUES);
      case 'day':
        return pick(DAY_VALUES);
      case 'ref':
      case 'refs':
        return idArb;
    }
  })();
  return pick(OPS_BY_TYPE[def.type]).chain((op): fc.Arbitrary<FilterCondition> => {
    if (op === 'exists') return fc.boolean().map((value) => ({ field, op, value }));
    if (op === 'in' || op === 'nin') {
      return fc
        .array(scalar, { maxLength: 3 })
        .map((vs) => ({ field, op, value: vs.filter((v) => typeof v !== 'boolean') }));
    }
    return scalar.map((value) => ({ field, op, value }));
  });
});

/** A chip's node: chip-shaped leaves and groups, so the grammar is exercised, not just random leaves. */
export const chipShapedNodeArb: fc.Arbitrary<Filter> = chipArb
  .filter((chip) => chip.kind !== 'advanced')
  .map((chip) => {
    const node = nodeFromChip(chip);
    if (node === undefined) throw new Error('A generated chip has no node');
    return node;
  });

/**
 * Filter trees over the Issue fields. `empties` lets groups be empty (`{and: []}` is true,
 * `{or: []}` false); without it every group has a child.
 */
export function filterArb(options: { empties: boolean } = { empties: true }): fc.Arbitrary<Filter> {
  const minLength = options.empties ? 0 : 1;
  return fc.letrec<{ node: Filter }>((tie) => ({
    node: fc.oneof(
      { depthSize: 'small', withCrossShrink: true },
      conditionArb,
      chipShapedNodeArb,
      fc.array(tie('node'), { minLength, maxLength: 3 }).map((and) => ({ and })),
      fc.array(tie('node'), { minLength, maxLength: 3 }).map((or) => ({ or })),
    ),
  })).node;
}

/** A tree with at most `FILTER_LIMITS`: what the schema accepts. */
export const validFilterArb = filterArb();

const instantOrNull = fc.option(
  fc.constantFrom(
    '2026-11-05T12:00:00.000Z',
    '2026-11-06T03:30:00.000Z',
    '2026-11-06T08:00:00.000Z',
  ),
  { nil: null },
);

export const rowArb: fc.Arbitrary<IssueFilterRow> = fc.record({
  teamId: pick(IDS),
  number: fc.integer({ min: 1, max: 99 }),
  title: pick(['Bug in login', 'bug', 'Fix it', 'Plan']),
  statusId: pick(STATUS_IDS),
  priority: numberArb,
  assigneeId: fc.option(pick(IDS), { nil: null }),
  creatorId: pick(IDS),
  labelIds: fc.uniqueArray(pick(IDS), { maxLength: 3 }),
  estimate: fc.option(numberArb, { nil: null }),
  dueDate: fc.option(pick(['2026-11-05', '2026-11-06', '2026-11-07', '2026-11-20']), { nil: null }),
  createdAt: instantOrNull,
  updatedAt: instantOrNull,
  startedAt: instantOrNull,
  canceledAt: instantOrNull,
  completedAt: instantOrNull,
  archivedAt: instantOrNull,
});

/** The category of each status id, as the replica would give it. */
const CATEGORIES = new Map<string, string>([
  [STATUS_IDS[0], 'started'],
  [STATUS_IDS[1], 'backlog'],
]);
export const categoryOf = (statusId: string): string | undefined => CATEGORIES.get(statusId);
