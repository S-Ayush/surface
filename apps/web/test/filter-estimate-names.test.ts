// PLAN-021 S13, SPEC-021 §3.2 item 4: an estimate chip and choice are named by the scales of the
// teams the page shows, not by the first team in the replica. SPEC-021 is silent when two teams'
// scales name one number differently, so the plain number is used (a plan choice, see "As built").
// (Not run yet: tests are paused until the end of M2.)
import type { Chip } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import {
  chipText,
  estimateChoices,
  estimateName,
  type FilterLookups,
} from '../src/features/filters/filter-values.js';
import { DES, ENG, LOOKUPS } from './filter-fixtures.js';

const tshirt = { scale: 'tshirt', extended: false, allowZero: false } as const;
const linear = { scale: 'linear', extended: false, allowZero: false } as const;

function withScales(eng: typeof tshirt | typeof linear, des: typeof tshirt | typeof linear) {
  const lookups: FilterLookups = {
    ...LOOKUPS,
    teams: [
      { id: ENG, key: 'ENG', name: 'Engineering', estimate: eng },
      { id: DES, key: 'DES', name: 'Design', estimate: des },
    ],
  };
  return lookups;
}

const estimate = (value: number): Chip => ({
  kind: 'values',
  field: 'estimate',
  values: [value],
  negate: false,
  noValue: false,
});

describe('estimate names follow the page’s teams', () => {
  const mixed = withScales(tshirt, linear);

  it('names a value by the T-shirt scale on the first team’s page', () => {
    expect(chipText(estimate(2), mixed, [ENG]).values).toBe('S');
    expect(estimateChoices(mixed, [ENG]).find((c) => c.id === 'estimate:2')?.label).toBe('S');
  });

  it('names the same value by its number on the second team’s page', () => {
    // The old code read `teams[0]` and said "S" here too.
    expect(chipText(estimate(2), mixed, [DES]).values).toBe('2');
    expect(estimateChoices(mixed, [DES]).find((c) => c.id === 'estimate:2')?.label).toBe('2');
  });

  it('uses the plain number when the scales in scope disagree', () => {
    expect(chipText(estimate(2), mixed, [ENG, DES]).values).toBe('2');
    expect(estimateName(mixed, [ENG, DES], 2)).toBe('2');
    expect(estimateChoices(mixed, [ENG, DES]).find((c) => c.id === 'estimate:2')?.label).toBe('2');
  });

  it('keeps the size name when every scale in scope agrees', () => {
    const same = withScales(tshirt, tshirt);
    expect(chipText(estimate(2), same, [ENG, DES]).values).toBe('S');
  });

  it('shows a number no scale in scope has as that number', () => {
    expect(chipText(estimate(99), mixed, [ENG]).values).toBe('99');
    expect(chipText(estimate(99), mixed, [ENG]).unknown).toBe(false);
  });
});
