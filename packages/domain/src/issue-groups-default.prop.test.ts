// SPEC-020 §4.1.1, AC-1: `DEFAULT_VIEW_STATE` gives the same groups and row order as M1's
// `statusGroups` (a team) and `namedStatusGroups` (several teams), so M1's list and My issues
// are unchanged when S14 switches them.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { NOW, lookups, status, team } from '../test/support/display-fixtures.js';
import { groupIssues, type DisplayIssue } from './issue-groups.js';
import { namedStatusGroups, statusGroups } from './issue-order.js';
import { DEFAULT_VIEW_STATE } from './view-state.js';

const ONE = lookups();
const MANY = lookups({
  teamView: false,
  teams: [team('t1', 'ENG'), team('t2', 'DES')],
  statuses: [
    ...ONE.statuses,
    status('d-todo', 'Todo', 'unstarted', 'a5', 't2'),
    status('d-prog', 'In Progress', 'started', 'a0', 't2'),
    status('d-qa', 'QA', 'started', 'a0', 't2'),
    status('d-done', 'Done', 'completed', 'a9', 't2'),
    // Names outside the basic plane and from U+E000 to U+FFFF tie on category and position, so
    // M1's own name order decides, whatever it is (UTF-16 units).
    status('d-x1', '\u{1F600}', 'started', 'a0', 't2'),
    status('d-x2', '\uFFFD', 'started', 'a0', 't2'),
    status('d-x3', '\uE000', 'started', 'a0', 't2'),
  ],
});

const issues = (statusIds: readonly string[]) =>
  fc.uniqueArray(fc.uuid(), { maxLength: 30 }).chain((ids) =>
    fc.tuple(
      ...ids.map((id) =>
        fc.record({
          id: fc.constant(id),
          teamId: fc.constant('t1'),
          title: fc.constant('x'),
          statusId: fc.constantFrom(...statusIds, 'gone'),
          priority: fc.integer({ min: 0, max: 4 }),
          assigneeId: fc.constant(null),
          labelIds: fc.constant<string[]>([]),
          estimate: fc.constant(null),
          dueDate: fc.constant(null),
          sortOrder: fc.constant('a0'),
          number: fc.option(fc.integer({ min: 1, max: 3 }), { nil: null }),
          createdAt: fc.constant('2026-11-01T00:00:00Z'),
          updatedAt: fc.constantFrom(
            '2026-11-12T10:00:00Z',
            '2026-11-12T10:00:01Z',
            '2026-11-12T12:00:00+02:00',
          ),
          completedAt: fc.constant(null),
          canceledAt: fc.constant(null),
        }),
      ),
    ),
  ) as fc.Arbitrary<DisplayIssue[]>;

describe('DEFAULT_VIEW_STATE against the M1 grouping functions (properties)', () => {
  it('gives statusGroups for a team: the same groups, the same issues in the same order', () => {
    fc.assert(
      fc.property(issues(ONE.statuses.map((s) => s.id)), (list) => {
        const mine = groupIssues(list, DEFAULT_VIEW_STATE, ONE, NOW);
        const m1 = statusGroups(ONE.statuses, list);
        expect(mine.map((g) => g.issues.map((i) => i.id))).toEqual(
          m1.map((g) => g.issues.map((i) => i.id)),
        );
        expect(mine.map((g) => g.name)).toEqual(m1.map((g) => g.name));
      }),
      propertyParameters({ seed: 20_221, numRuns: 300 }),
    );
  });

  it('gives namedStatusGroups for several teams, My issues as M1 shows it', () => {
    fc.assert(
      fc.property(issues(MANY.statuses.map((s) => s.id)), (list) => {
        const mine = groupIssues(list, DEFAULT_VIEW_STATE, MANY, NOW);
        const m1 = namedStatusGroups(MANY.statuses, list);
        expect(mine.map((g) => g.issues.map((i) => i.id))).toEqual(
          m1.map((g) => g.issues.map((i) => i.id)),
        );
        expect(mine.map((g) => `${g.name}`)).toEqual(m1.map((g) => g.name));
        expect(mine.map((g) => g.key)).toEqual(m1.map((g) => `status:${g.category}:${g.name}`));
      }),
      propertyParameters({ seed: 20_222, numRuns: 300 }),
    );
  });

  it('gives namedStatusGroups on My issues for someone in one team, and keeps the keys when they join another', () => {
    const mineOne = { ...ONE, teamView: false };
    const withSecond = {
      ...MANY,
      statuses: [...ONE.statuses, ...MANY.statuses.filter((s) => s.teamId === 't2')],
    };
    fc.assert(
      fc.property(issues(ONE.statuses.map((s) => s.id)), (list) => {
        const one = groupIssues(list, DEFAULT_VIEW_STATE, mineOne, NOW);
        const m1 = namedStatusGroups(ONE.statuses, list);
        expect(one.map((g) => g.issues.map((i) => i.id))).toEqual(
          m1.map((g) => g.issues.map((i) => i.id)),
        );
        expect(one.map((g) => g.key)).toEqual(m1.map((g) => `status:${g.category}:${g.name}`));
        // The same issues after a second team joins: the keys of the groups they are in don't change.
        const two = groupIssues(list, DEFAULT_VIEW_STATE, withSecond, NOW);
        expect(two.map((g) => g.key)).toEqual(one.map((g) => g.key));
      }),
      propertyParameters({ seed: 20_223, numRuns: 200 }),
    );
  });
});
