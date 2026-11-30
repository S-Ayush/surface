// PLAN-021 S2, SPEC-021 AC-33 (`teamsAViewCanMatch` property), E46, E56 (the rule): Team chips
// intersect; ids that are not replica teams drop out; it never misses a row the filter matches.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Filter } from './filter/index.js';
import { filterIssues, type IssueFilterRow } from './issue-filter.js';
import { uid } from './view-scope-world.js';
import { teamsAViewCanMatch } from './view-teams.js';

const REPLICA = [1, 2, 3].map(uid);
const ids = fc.integer({ min: 1, max: 5 }).map(uid); // 4 and 5 are not replica teams
const cond = (op: string, value: unknown): Filter => ({ field: 'team', op, value }) as Filter;

const teamCondition: fc.Arbitrary<Filter> = fc.oneof(
  ids.map((id) => cond('eq', id)),
  ids.map((id) => cond('neq', id)),
  fc.array(ids, { maxLength: 3 }).map((list) => cond('in', list)),
  fc.array(ids, { maxLength: 3 }).map((list) => cond('nin', list)),
  fc.constant<Filter>({ field: 'priority', op: 'eq', value: 1 }),
);
const filter: fc.Arbitrary<Filter> = fc.letrec<{ node: Filter }>((tie) => ({
  node: fc.oneof(
    { depthSize: 'small' },
    teamCondition,
    fc.array(tie('node'), { maxLength: 3 }).map((and) => ({ and })),
    fc.array(tie('node'), { maxLength: 3 }).map((or) => ({ or })),
  ),
})).node;

const rows = REPLICA.map((teamId, i): IssueFilterRow => ({
  teamId,
  number: i,
  title: 't',
  statusId: null,
  priority: 1,
  assigneeId: null,
  creatorId: null,
  labelIds: [],
  estimate: null,
  dueDate: null,
  createdAt: null,
  updatedAt: null,
  startedAt: null,
  canceledAt: null,
  completedAt: null,
  archivedAt: null,
}));
const ctx = { now: 0, timeZone: 'UTC', me: null };

describe('teamsAViewCanMatch', () => {
  it('intersects several Team chips and drops ids that are not replica teams', () => {
    const view = {
      teamId: null,
      filters: [{ and: [cond('in', [uid(1), uid(2), uid(4)]), cond('eq', uid(2))] }],
    };
    expect(teamsAViewCanMatch(view, REPLICA)).toEqual([uid(2)]);
    expect(teamsAViewCanMatch({ teamId: null, filters: [cond('eq', uid(5))] }, REPLICA)).toEqual(
      [],
    );
  });

  it('does not narrow on neq, nin, an or or a nested group', () => {
    for (const f of [
      cond('neq', uid(1)),
      cond('nin', [uid(1)]),
      { or: [cond('eq', uid(1)), cond('eq', uid(2))] },
      { and: [{ and: [cond('eq', uid(1))] }] },
      null,
    ]) {
      expect(teamsAViewCanMatch({ teamId: null, filters: [f] }, REPLICA)).toEqual(REPLICA);
    }
  });

  it('judges each filter alone and intersects them, and a team view is its team', () => {
    const view = {
      teamId: null,
      filters: [cond('in', [uid(1), uid(2)]), cond('in', [uid(2), uid(3)])],
    };
    expect(teamsAViewCanMatch(view, REPLICA)).toEqual([uid(2)]);
    expect(teamsAViewCanMatch({ teamId: uid(3), filters: [] }, REPLICA)).toEqual([uid(3)]);
  });

  it('compares ids without case and lists each replica team once', () => {
    const view = { teamId: null, filters: [cond('eq', uid(1).toUpperCase())] };
    expect(teamsAViewCanMatch(view, [uid(1), uid(1).toUpperCase(), uid(2)])).toEqual([uid(1)]);
  });

  it('never misses a row: every replica row a filter matches is in a team it returns', () => {
    fc.assert(
      fc.property(fc.array(filter, { maxLength: 3 }), (filters) => {
        const teams = new Set(teamsAViewCanMatch({ teamId: null, filters }, REPLICA));
        let matching: IssueFilterRow[] = rows;
        for (const f of filters) matching = filterIssues(matching, f, ctx, () => undefined);
        for (const row of matching) expect(teams.has(String(row.teamId))).toBe(true);
      }),
      propertyParameters({ seed: 21_301, numRuns: 500 }),
    );
  });
});
