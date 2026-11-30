// PLAN-020 S1, SPEC-020 AC-1 (property part): `readViewState` of any JSON never throws and always
// passes `ViewStateSchema`; reading twice is reading once; a valid state reads as itself.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { COMPLETED_WINDOWS } from './completed-window.js';
import {
  readViewState,
  VIEW_GROUP_COUNTS,
  VIEW_LAYOUTS,
  VIEW_ORDERING_FIELDS,
  VIEW_PLAIN_GROUPINGS,
  VIEW_PROPERTIES,
  ViewStateSchema,
  sameGrouping,
  type ViewGrouping,
  type ViewState,
} from './view-state.js';
import { GROUPING_KEY_NAMES, idKey, labelNameKey, NONE_KEY, valueKey } from './view-state-keys.js';

const grouping: fc.Arbitrary<ViewGrouping> = fc.oneof(
  fc.constantFrom(...VIEW_PLAIN_GROUPINGS),
  fc.uuid().map((labelGroup) => ({ labelGroup })),
);

const groupKey = fc.oneof(
  fc.uuid().map(idKey),
  fc.string({ minLength: 1, maxLength: 30 }).map(labelNameKey),
  fc.integer({ min: 0, max: 4 }).map(valueKey),
  fc.constant(NONE_KEY),
  // Keys that name nothing: kept as they are, for the scope check to answer (SPEC-021 §4.4).
  fc.string({ maxLength: 40 }),
);

const hiddenColumns = fc.dictionary(
  fc.constantFrom(...GROUPING_KEY_NAMES),
  fc.array(groupKey, { maxLength: 8 }),
  { maxKeys: 4 },
);

const validState: fc.Arbitrary<ViewState> = fc
  .record({
    version: fc.constant(1 as const),
    layout: fc.constantFrom(...VIEW_LAYOUTS),
    grouping,
    subGrouping: grouping,
    ordering: fc.record({
      field: fc.constantFrom(...VIEW_ORDERING_FIELDS),
      reversed: fc.boolean(),
    }),
    completedIssues: fc.constantFrom(...COMPLETED_WINDOWS),
    showEmptyGroups: fc.record({ list: fc.boolean(), board: fc.boolean() }),
    showSubIssues: fc.boolean(),
    groupCount: fc.constantFrom(...VIEW_GROUP_COUNTS),
    properties: fc.uniqueArray(fc.constantFrom(...VIEW_PROPERTIES)),
    hiddenColumns,
  })
  .map((state) =>
    sameGrouping(state.subGrouping, state.grouping) ? { ...state, subGrouping: 'none' } : state,
  );

/** A valid state with some fields replaced by junk, plus unknown fields. */
const damagedState = fc
  .tuple(
    validState,
    fc.dictionary(fc.constantFrom(...Object.keys(readViewState({}))), fc.jsonValue()),
    fc.dictionary(fc.string(), fc.jsonValue()),
  )
  .map(([state, replaced, extra]) => ({ ...extra, ...state, ...replaced }));

describe('readViewState (properties)', () => {
  it('never throws and always passes the strict schema, for any JSON', () => {
    fc.assert(
      fc.property(fc.oneof(fc.jsonValue(), damagedState), (json) => {
        const read = readViewState(json);
        expect(ViewStateSchema.safeParse(read).success).toBe(true);
      }),
      propertyParameters({ seed: 20_001, numRuns: 500 }),
    );
  });

  it('is idempotent: reading what was read changes nothing', () => {
    fc.assert(
      fc.property(fc.oneof(fc.jsonValue(), damagedState), (json) => {
        const once = readViewState(json);
        expect(readViewState(once)).toEqual(once);
      }),
      propertyParameters({ seed: 20_002, numRuns: 300 }),
    );
  });

  it('reads a valid state as itself', () => {
    fc.assert(
      fc.property(validState, (state) => {
        expect(ViewStateSchema.safeParse(state).success).toBe(true);
        expect(readViewState(state)).toEqual(state);
      }),
      propertyParameters({ seed: 20_003, numRuns: 300 }),
    );
  });

  it('never reads a sub-grouping equal to the grouping', () => {
    fc.assert(
      fc.property(fc.oneof(fc.jsonValue(), damagedState), (json) => {
        const read = readViewState(json);
        expect(read.subGrouping === 'none' || !sameGrouping(read.subGrouping, read.grouping)).toBe(
          true,
        );
      }),
      propertyParameters({ seed: 20_004, numRuns: 300 }),
    );
  });
});
