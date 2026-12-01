// PLAN-021 S5 (permissions.md §5 "View preferences"): a preference is in its owner's `user:<id>`
// group and in no other, whatever it names. Property with the full case count (leak property,
// `{ full: true }`). NOT RUN (M2 test pause).
// Mutation to check: make `ViewPreference.groupsOf` also return `workspace` or `team:<teamId>`:
// the first two tests fail.
import { randomUUID } from 'node:crypto';
import { propertyParameters } from '@surface/config/properties';
import { preferenceColumns, type PreferenceKey } from '@surface/domain/model';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { SYNCED_MODELS } from '../src/sync/models.js';

const keyArb: fc.Arbitrary<PreferenceKey> = fc.oneof(
  fc.record({
    target: fc.constant('team' as const),
    teamId: fc.uuid(),
    tab: fc.constantFrom('all' as const, 'active' as const, 'backlog' as const),
  }),
  fc.record({ target: fc.constant('view' as const), viewId: fc.uuid() }),
  fc.record({ target: fc.constant('label' as const), labelId: fc.uuid() }),
  fc.record({
    target: fc.constant('myIssues' as const),
    tab: fc.constantFrom('assigned' as const, 'created' as const),
  }),
);

describe('which sync groups a view preference is in', () => {
  it('is its owner’s user group only, for every target', () => {
    fc.assert(
      fc.property(fc.uuid(), keyArb, (userId, key) => {
        const row = { id: randomUUID(), userId, ...preferenceColumns(key), display: {} };
        expect(SYNCED_MODELS.ViewPreference.groupsOf(row)).toEqual([`user:${userId}`]);
      }),
      propertyParameters({ seed: 2105101, numRuns: 300 }, { full: true }),
    );
  });

  it('is in no group when the row has no owner', () => {
    expect(SYNCED_MODELS.ViewPreference.groupsOf({ id: randomUUID() })).toEqual([]);
  });

  it('is declared as owner-only: grouped by userId, no team column', () => {
    expect(SYNCED_MODELS.ViewPreference.groupFields).toEqual(['userId']);
    expect(SYNCED_MODELS.ViewPreference.teamColumn).toBeNull();
  });
});
