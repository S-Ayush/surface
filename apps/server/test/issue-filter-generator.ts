// The generator of the Issue filter conformance test (`issue-filter-conformance.int.test.ts`),
// kept free of Postgres so `issue-filter-generator.test.ts` can check the shape of its sample.
// SPEC-021 §3.11 item 11, AC-24: the generated trees must reach at least 3 levels of groups and
// put chip-shaped conditions (the `or` of "no value" and values) inside `or` groups.
import {
  ISSUE_FILTER_FIELDS,
  isChipShaped,
  OPS_BY_TYPE,
  type Filter,
  type FilterOp,
} from '@surface/domain';
import fc from 'fast-check';

export type FieldName = keyof typeof ISSUE_FILTER_FIELDS;
export const FIELD_NAMES = Object.keys(ISSUE_FILTER_FIELDS).filter(
  (name): name is FieldName => name in ISSUE_FILTER_FIELDS,
);

// ── Value pools: rows and filters draw from the same values so filters hit ───

/** Titles are 1–255 characters (the `issues_title_check`). */
export const TEXTS = [
  'Bug',
  'bug',
  'BUG fix',
  'İstanbul',
  'istanbul',
  'ΟΔΟΣ',
  'οδος',
  'Straße',
  'STRASSE',
  '100% _done_ \\o/',
  'naïve',
  'nai\u0308ve',
  '😀 emoji',
  'ǅungla',
];
export const CONTAINS = [
  '',
  'bug',
  'BUG',
  'İ',
  'i\u0307',
  'ος',
  'σ',
  'ss',
  'ß',
  '%',
  '_',
  '\\',
  'e\u0308',
  '😀',
  'ǆ',
];
export const INSTANTS = [
  '2026-03-08T06:59:59.999Z',
  '2026-03-08T07:00:00.000Z',
  '2026-03-08T07:00:00.001Z',
  '2026-03-29T00:59:59.999Z',
  '2026-03-29T01:00:00.000Z',
  '2026-03-22T07:00:00.000Z',
  '2028-02-29T12:00:00.000Z',
  '1999-12-31T23:59:59.999Z',
];
const INSTANT_FILTER_VALUES = [
  ...INSTANTS,
  '2026-03-08T01:59:59.999-05:00',
  '2026-03-08T02:00:00+00:00',
  '-P14D',
  '-PT1M',
  'P1W',
  '-P1DT2H',
  'P0D',
];
export const DAYS = [
  '2026-02-28',
  '2026-03-07',
  '2026-03-08',
  '2026-03-09',
  '2026-03-21',
  '2026-03-22',
  '2026-03-23',
  '2028-02-29',
  '2026-12-31',
];
const DAY_FILTER_VALUES = [...DAYS, '-P1D', 'P0D', 'P1D', '-P2W', 'P1W'];
export const PRIORITIES = [0, 1, 2, 3, 4];
export const ESTIMATES = [0, 1, 2, 3, 5, 8, 21];
const NUMBER_FILTER_VALUES = [...PRIORITIES, ...ESTIMATES, -0, 2.5, -1, 0.1, 2 ** 53, 12, 25];

export const pick = <T>(values: readonly T[]) => fc.constantFrom(...values);

/** The ids a reference filter names: those of its own kind, so most filters hit some rows. */
export type RefPools = Partial<Record<FieldName, readonly string[]>>;

/** The fields the chips offer "No F" for (SPEC-021 §3.2 item 4): the `or` of it and values. */
const NO_VALUE_FIELDS: readonly FieldName[] = ['assignee', 'labels', 'estimate'];

export interface FilterGenerator {
  readonly conditionArb: fc.Arbitrary<Filter>;
  readonly filterArb: fc.Arbitrary<Filter>;
}

/** `refPools` names the ids a reference filter draws from (besides `me` and an upper-cased id). */
export function createFilterGenerator(
  refPools: RefPools,
  /** Ids that may appear in a reference filter upper-cased, whatever field it is on. */
  upperCased: readonly string[] = [],
): FilterGenerator {
  function scalarArb(field: FieldName, op: FilterOp): fc.Arbitrary<string | number | boolean> {
    const def = ISSUE_FILTER_FIELDS[field];
    switch (def.type) {
      case 'boolean':
        return fc.boolean();
      case 'text':
        return op === 'contains' ? pick(CONTAINS) : pick(TEXTS);
      case 'enum':
        return pick(def.values);
      case 'number':
        return pick(NUMBER_FILTER_VALUES);
      case 'instant':
        return pick(INSTANT_FILTER_VALUES);
      case 'day':
        return pick(DAY_FILTER_VALUES);
      case 'ref':
      case 'refs': {
        // The M3 references have no rows in this harness: any id answers "none" on both sides.
        const pool = refPools[field] ?? ['0190f0c0-0000-7000-8000-0000000003a3'];
        const [first] = pool;
        return fc.oneof(
          pick(pool),
          fc.constant('me'),
          fc.constant((first ?? 'me').toUpperCase()),
          ...upperCased.map((id) => fc.constant(id.toUpperCase())),
        );
      }
    }
  }

  const conditionArb: fc.Arbitrary<Filter> = pick(FIELD_NAMES).chain((field) =>
    pick(OPS_BY_TYPE[ISSUE_FILTER_FIELDS[field].type]).chain((op): fc.Arbitrary<Filter> => {
      if (op === 'exists') return fc.boolean().map((value) => ({ field, op, value }));
      if (op === 'in' || op === 'nin') {
        return fc.array(scalarArb(field, op), { maxLength: 4 }).map((vs) => ({
          field,
          op,
          value: vs.flatMap((v) => (typeof v === 'boolean' ? [] : [v])),
        }));
      }
      return scalarArb(field, op).map((value) => ({ field, op, value }));
    }),
  );

  /**
   * A chip-shaped condition (SPEC-021 §3.2 item 6): the `or` of "No F" and values, the `and` of
   * "not No F" and the values to leave out, or the plain "is" / "is not" node. The `or` of
   * "no value" and values comes first, for it is the one that makes a group nest.
   */
  const noValueOrArb: fc.Arbitrary<Filter> = pick(NO_VALUE_FIELDS).chain((field) =>
    fc.array(scalarArb(field, 'in'), { minLength: 1, maxLength: 3 }).map((raw): Filter => {
      const vs = raw.flatMap((v) => (typeof v === 'boolean' ? [] : [v]));
      const [only] = vs;
      const isNode: Filter =
        vs.length === 1 && only !== undefined
          ? { field, op: 'eq', value: only }
          : { field, op: 'in', value: vs };
      return { or: [{ field, op: 'exists', value: false }, isNode] };
    }),
  );
  const chipShapedArb: fc.Arbitrary<Filter> = fc.oneof(
    { weight: 3, arbitrary: noValueOrArb },
    {
      weight: 1,
      arbitrary: pick(['assignee', 'labels'] as const).chain((field) =>
        scalarArb(field, 'neq').map((value): Filter => ({
          and: [
            { field, op: 'exists', value: true },
            { field, op: 'neq', value },
          ],
        })),
      ),
    },
    {
      weight: 1,
      arbitrary: fc
        .uniqueArray(scalarArb('labels', 'eq'), { minLength: 2, maxLength: 3 })
        .map((vs): Filter => ({ and: vs.map((value) => ({ field: 'labels', op: 'eq', value })) })),
    },
  );

  const base: fc.Arbitrary<Filter> = fc.letrec<{ node: Filter }>((tie) => ({
    node: fc.oneof(
      { depthSize: 'small', withCrossShrink: true },
      conditionArb,
      { weight: 1, arbitrary: chipShapedArb },
      fc.array(tie('node'), { maxLength: 3 }).map((and) => ({ and })),
      fc.array(tie('node'), { maxLength: 3 }).map((or) => ({ or })),
      // An `or` group that holds a chip-shaped `or` of "no value" and values, and more.
      fc
        .tuple(noValueOrArb, fc.array(tie('node'), { maxLength: 2 }))
        .map(([chip, rest]): Filter => ({ or: [chip, ...rest] })),
    ),
  })).node;

  /** `levels` nested groups, alternating `and` and `or`, with a sibling at each level. */
  function nested(levels: number): fc.Arbitrary<Filter> {
    if (levels === 0) return fc.oneof(conditionArb, chipShapedArb);
    return fc
      .tuple(nested(levels - 1), fc.oneof(conditionArb, chipShapedArb), fc.boolean())
      .map(([child, sibling, first]): Filter => {
        const children = first ? [child, sibling] : [sibling, child];
        return levels % 2 === 0 ? { and: children } : { or: children };
      });
  }
  // At least 3 levels of groups, up to 5; a share of the sample, so shallow trees stay common.
  const deep = fc.integer({ min: 3, max: 5 }).chain(nested);

  return {
    conditionArb,
    filterArb: fc.oneof({ weight: 4, arbitrary: base }, { weight: 1, arbitrary: deep }),
  };
}

// ── The shape the sample must reach (SPEC-021 §3.11 item 11, AC-24) ───────────

export interface Shape {
  /** Levels of `and`/`or` groups on the deepest path (a condition or a chip-shaped node is 0). */
  readonly groupDepth: number;
  /** An `or` group holds a chip-shaped `or` of "no value" and values. */
  readonly chipInOr: boolean;
}

export function shapeOf(filter: Filter): Shape {
  const walk = (node: Filter): Shape => {
    // A chip-shaped group is one condition of the bar, so it adds no level of its own.
    if (isChipShaped(node)) return { groupDepth: 0, chipInOr: false };
    if (!('and' in node) && !('or' in node)) return { groupDepth: 0, chipInOr: false };
    const children = 'and' in node ? node.and : node.or;
    let groupDepth = 0;
    let chipInOr = false;
    for (const child of children) {
      const shape = walk(child);
      groupDepth = Math.max(groupDepth, shape.groupDepth);
      chipInOr ||= shape.chipInOr;
      if ('or' in node && 'or' in child && isChipShaped(child)) chipInOr = true;
    }
    return { groupDepth: groupDepth + 1, chipInOr };
  };
  return walk(filter);
}

export const SAMPLE_SHAPE_MINIMUM = {
  /** Levels of groups the deepest generated tree must reach. */
  groupDepth: 3,
  /** Generated trees that hold a chip-shaped `or` inside an `or` group. */
  chipInOrTrees: 1,
} as const;

/** What a sample of generated filters reaches, for the assertions of both tests. */
export function sampleShape(filters: readonly Filter[]): {
  maxGroupDepth: number;
  chipInOrTrees: number;
} {
  let maxGroupDepth = 0;
  let chipInOrTrees = 0;
  for (const filter of filters) {
    const shape = shapeOf(filter);
    maxGroupDepth = Math.max(maxGroupDepth, shape.groupDepth);
    if (shape.chipInOr) chipInOrTrees += 1;
  }
  return { maxGroupDepth, chipInOrTrees };
}
