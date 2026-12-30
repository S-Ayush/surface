// PLAN-030 S5: a partial bootstrap streams IssueRelation, chosen by its groups alone. The groups
// name only teams whose audience may see both ends (`relationSyncGroups`), so no more is needed.
import { relationSyncGroups, teamGroup } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import { rowsWhere } from '../src/sync/bootstrap.js';
import { syncRegistry } from '../src/sync/registry.js';

describe('relations in a partial bootstrap', () => {
  const relation = syncRegistry({ includeFixtures: false }).eager.find(
    (m) => m.name === 'IssueRelation',
  );

  it('streams IssueRelation in a partial bootstrap, filtered by groups', () => {
    expect(relation?.issueRows).toBe('relation');
    expect(relation === undefined ? '' : rowsWhere(relation)).toBe('sync_groups && $1::text[]');
  });

  it('never gives a public team a relation with an end in a private team', () => {
    const open = { id: 'a', private: false };
    const secret = { id: 'b', private: true };
    expect(relationSyncGroups(open, secret)).toEqual([teamGroup('b')]);
    expect(relationSyncGroups(secret, open)).toEqual([teamGroup('b')]);
  });
});
