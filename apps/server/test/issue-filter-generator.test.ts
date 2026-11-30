// SPEC-021 §3.11 item 11, AC-24 (PLAN-021 S1): the conformance test's generator reaches deep
// trees and chip-shaped conditions inside `or` groups. The sample assertion needs no Postgres, so
// it runs here; the conformance test asserts the same on the filters it really compared.
import { randomUUID } from 'node:crypto';
import { FilterSchema, type Filter } from '@surface/domain';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  createFilterGenerator,
  SAMPLE_SHAPE_MINIMUM,
  sampleShape,
  shapeOf,
} from './issue-filter-generator.js';

const ids = [randomUUID(), randomUUID(), randomUUID()];
const { filterArb } = createFilterGenerator({
  team: ids,
  status: ids,
  assignee: ids,
  creator: ids,
  labels: ids,
});

describe('Issue filter conformance generator', () => {
  it('reaches at least 3 levels of groups and puts chip-shaped nodes inside or groups', () => {
    // The conformance test generates 300 runs of 5 filters, 1,500 in all.
    const sample = fc.sample(filterArb, { seed: 20261116, numRuns: 1_500 });
    const shape = sampleShape(sample);
    expect(shape.maxGroupDepth).toBeGreaterThanOrEqual(SAMPLE_SHAPE_MINIMUM.groupDepth);
    expect(shape.chipInOrTrees).toBeGreaterThanOrEqual(SAMPLE_SHAPE_MINIMUM.chipInOrTrees);
  });

  it('only generates trees FilterSchema accepts', () => {
    for (const filter of fc.sample(filterArb, { seed: 7, numRuns: 500 })) {
      expect(FilterSchema.safeParse(filter).success).toBe(true);
    }
  });

  it('measures depth and a chip-shaped or inside an or group', () => {
    const chip: Filter = {
      or: [
        { field: 'assignee', op: 'exists', value: false },
        { field: 'assignee', op: 'eq', value: ids[0] ?? 'me' },
      ],
    };
    const leaf: Filter = { field: 'priority', op: 'eq', value: 1 };
    expect(shapeOf(leaf)).toEqual({ groupDepth: 0, chipInOr: false });
    expect(shapeOf({ and: [chip, leaf] })).toEqual({ groupDepth: 1, chipInOr: false });
    expect(shapeOf({ or: [leaf, chip] })).toEqual({ groupDepth: 1, chipInOr: true });
    expect(shapeOf({ or: [{ and: [{ or: [leaf, chip] }] }] }).groupDepth).toBe(3);
    expect(shapeOf({ or: [{ and: [leaf] }, leaf] }).chipInOr).toBe(false);
  });
});
