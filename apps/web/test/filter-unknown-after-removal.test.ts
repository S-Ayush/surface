// PLAN-021 S13, SPEC-021 E1, E20, D13: a chip keeps the ids it was built with. When the replica no
// longer holds the team's data (the user left the team, the team went private), the chip reads
// "Unknown …", flags itself as unknown and reveals no name. (Not run yet: tests paused in M2.)
import type { Chip } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import { chipText, type FilterLookups } from '../src/features/filters/filter-values.js';
import { BUG, DES, DES_BUG, DES_REVIEW, ENG, LOOKUPS } from './filter-fixtures.js';

const withoutDesign: FilterLookups = {
  ...LOOKUPS,
  teams: LOOKUPS.teams.filter((t) => t.id !== DES),
  statuses: LOOKUPS.statuses.filter((s) => s.teamId !== DES),
  labels: LOOKUPS.labels.filter((l) => l.teamId !== DES),
};

const chip = (field: 'status' | 'labels' | 'team', values: string[]): Chip => ({
  kind: 'values',
  field,
  values,
  negate: false,
  noValue: false,
});

describe('a chip after its team’s data is gone from the replica', () => {
  it('names the design status before and "Unknown status" after', () => {
    expect(chipText(chip('status', [DES_REVIEW]), LOOKUPS)).toMatchObject({
      values: 'In Review',
      unknown: false,
    });
    expect(chipText(chip('status', [DES_REVIEW]), withoutDesign)).toMatchObject({
      values: 'Unknown status',
      unknown: true,
    });
  });

  it('says "Unknown label" for the other team’s label and keeps the known one', () => {
    const text = chipText(chip('labels', [BUG, DES_BUG]), withoutDesign, [ENG]);
    expect(text.values).toBe('Bug, Unknown label');
    expect(text.unknown).toBe(true);
    expect(text.values).not.toContain('Design');
  });

  it('says "Unknown team" for the removed team and never its key', () => {
    const text = chipText(chip('team', [DES]), withoutDesign);
    expect(text.values).toBe('Unknown team');
    expect(text.name).not.toContain('DES');
  });
});
