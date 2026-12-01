// SPEC-020 AC-2 and AC-26: each issue is in exactly the groups its value selects, counts add up,
// row keys are unique, and the output does not depend on the input order.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  NOW,
  label,
  lookups,
  state,
  status,
  team,
  user,
} from '../test/support/display-fixtures.js';
import {
  groupIssues,
  type DisplayGroup,
  type DisplayIssue,
  type GroupLookups,
} from './issue-groups.js';
import type { ViewGrouping } from './view-state.js';

const L: GroupLookups = lookups({
  teamView: false,
  teams: [team('t2', 'DES'), team('t1', 'ENG')],
  statuses: [
    ...lookups().statuses,
    status('d-todo', 'Todo', 'unstarted', 'a5', 't2'),
    status('d-done', 'Done', 'completed', 'a5', 't2'),
  ],
  users: [user('u1', 'Ada'), user('u2', 'ada'), user('u3', 'Bob', false)],
  labels: [
    label('g', 'Type', { isGroup: true, exclusive: false }),
    label('x', 'Bug', { parentId: 'g' }),
    label('y', 'Feature', { parentId: 'g' }),
    label('a', 'Bug', { teamId: null }),
    label('b', 'bug'),
    label('c', 'Chore'),
  ],
});

const LABEL_IDS = ['x', 'y', 'a', 'b', 'c', 'gone'] as const;

const issues = fc
  .uniqueArray(fc.string({ minLength: 1, maxLength: 3 }), { maxLength: 14 })
  .chain((ids) =>
    fc.tuple(
      ...ids.map((id) =>
        fc.record({
          id: fc.constant(id),
          teamId: fc.constantFrom('t1', 't2', 'tX'),
          title: fc.constantFrom('a', 'B', 'c'),
          statusId: fc.constantFrom(...L.statuses.map((s) => s.id), 'gone'),
          priority: fc.integer({ min: 0, max: 4 }),
          assigneeId: fc.constantFrom<string | null>(null, 'u1', 'u2', 'u3', 'gone'),
          labelIds: fc.uniqueArray(fc.constantFrom(...LABEL_IDS), { maxLength: 4 }),
          estimate: fc.option(fc.integer({ min: 0, max: 8 }), { nil: null }),
          dueDate: fc.constant(null),
          sortOrder: fc.constantFrom('a0', 'a1', 'a2'),
          number: fc.option(fc.integer({ min: 1, max: 3 }), { nil: null }),
          createdAt: fc.constant('2026-11-01T00:00:00Z'),
          updatedAt: fc.constantFrom('2026-11-01T00:00:00Z', '2026-11-02T00:00:00Z'),
          completedAt: fc.constantFrom<string | null>(
            null,
            '2026-11-29T00:00:00Z',
            '2026-10-01T00:00:00Z',
          ),
          canceledAt: fc.constant(null),
        }),
      ),
    ),
  ) as fc.Arbitrary<DisplayIssue[]>;

const groupings = fc.constantFrom<ViewGrouping>(
  'none',
  'status',
  'statusType',
  'assignee',
  'priority',
  'label',
  'team',
  { labelGroup: 'g' },
);

const viewState = fc.record({
  grouping: groupings,
  subGrouping: groupings,
  ordering: fc.record({
    field: fc.constantFrom('manual', 'title', 'status', 'priority', 'assignee', 'estimate'),
    reversed: fc.boolean(),
  }),
  completedIssues: fc.constantFrom('all', 'pastDay', 'pastWeek', 'none'),
  empty: fc.boolean(),
});

type ViewCase = typeof viewState extends fc.Arbitrary<infer T> ? T : never;

const build = (v: ViewCase) =>
  state({
    grouping: v.grouping,
    subGrouping: v.subGrouping,
    ordering: v.ordering,
    completedIssues: v.completedIssues,
    showEmptyGroups: { list: v.empty, board: v.empty },
  });

function leaves<I>(groups: readonly DisplayGroup<I>[]): DisplayGroup<I>[] {
  return groups.flatMap((g) => (g.subGroups === null ? [g] : leaves(g.subGroups)));
}

/** The groups as plain data: keys, paths, counts and issue ids. */
function shape<I extends DisplayIssue>(groups: readonly DisplayGroup<I>[]): unknown {
  return groups.map((g) => ({
    path: g.path,
    count: g.count,
    estimateSum: g.estimateSum,
    ids: g.issues.map((i) => i.id),
    rows: g.rows.map((r) => r.key),
    sub: g.subGroups === null ? null : shape(g.subGroups),
  }));
}

describe('groupIssues (properties)', () => {
  it('has unique row keys, and counts and estimate sums that match the issues', () => {
    fc.assert(
      fc.property(issues, viewState, (list, v) => {
        const groups = groupIssues(list, build(v), L, NOW);
        const rows = leaves(groups).flatMap((g) => g.rows.map((r) => r.key));
        expect(new Set(rows).size).toBe(rows.length);
        const paths = new Set<string>();
        const walk = (gs: readonly DisplayGroup<DisplayIssue>[]) => {
          for (const g of gs) {
            expect(paths.has(g.path)).toBe(false);
            paths.add(g.path);
            expect(g.count).toBe(g.issues.length);
            expect(new Set(g.issues.map((i) => i.id)).size).toBe(g.count);
            expect(g.estimateSum).toBe(g.issues.reduce((n, i) => n + (i.estimate ?? 0), 0));
            if (g.subGroups !== null) {
              // Every issue of a group is in at least one of its sub-groups.
              const inSub = new Set(g.subGroups.flatMap((s) => s.issues.map((i) => i.id)));
              for (const i of g.issues) expect(inSub.has(i.id)).toBe(true);
              walk(g.subGroups);
            } else expect(g.rows).toHaveLength(g.count);
          }
        };
        walk(groups);
      }),
      propertyParameters({ seed: 20_211, numRuns: 400 }),
    );
  });

  it('puts an issue in exactly the label groups its known labels select', () => {
    fc.assert(
      fc.property(issues, (list) => {
        const groups = groupIssues(
          list,
          state({ grouping: 'label', completedIssues: 'all' }),
          L,
          NOW,
        );
        const nameOf = new Map(L.labels.map((l) => [l.id, l.name]));
        // Whatever the grouping, an issue whose status or team the lookups lack is not shown
        // (the rule at the top of `groupIssues`, which follows M1's lists; SPEC-020 AC-2 does not
        // state it): it is in no group at all.
        const teamIds = new Set(L.teams.map((t) => t.id));
        const statusIds = new Set(L.statuses.map((s) => s.id));
        const shown = list.filter((i) => teamIds.has(i.teamId) && statusIds.has(i.statusId));
        for (const i of list) {
          const names = new Set(i.labelIds.flatMap((id) => nameOf.get(id) ?? []));
          const expected = !shown.includes(i)
            ? []
            : names.size === 0
              ? ['none']
              : [...names].map((n) => `label:${n}`);
          const actual = groups
            .filter((g) => g.issues.some((x) => x.id === i.id))
            .map((g) => g.key);
          expect(actual.sort()).toEqual(expected.sort());
        }
        const total = groups.reduce((n, g) => n + g.count, 0);
        const wanted = shown.reduce(
          (n, i) => n + Math.max(1, new Set(i.labelIds.flatMap((id) => nameOf.get(id) ?? [])).size),
          0,
        );
        expect(total).toBe(wanted);
      }),
      propertyParameters({ seed: 20_212, numRuns: 300 }),
    );
  });

  it('gives the same groups and rows whatever the input order', () => {
    fc.assert(
      fc.property(issues, viewState, fc.integer(), (list, v, shift) => {
        const k = list.length === 0 ? 0 : Math.abs(shift) % list.length;
        const shuffled = [...list.slice(k), ...list.slice(0, k)].reverse();
        expect(shape(groupIssues(shuffled, build(v), L, NOW))).toEqual(
          shape(groupIssues(list, build(v), L, NOW)),
        );
      }),
      propertyParameters({ seed: 20_213, numRuns: 300 }),
    );
  });

  it('with Show empty groups on, only adds empty groups to what is shown with it off', () => {
    fc.assert(
      fc.property(issues, viewState, (list, v) => {
        const off = groupIssues(list, build({ ...v, empty: false }), L, NOW);
        const on = groupIssues(list, build({ ...v, empty: true }), L, NOW);
        const onByKey = new Map(on.map((g) => [g.key, g]));
        for (const g of off) {
          expect(onByKey.get(g.key)?.issues.map((i) => i.id)).toEqual(g.issues.map((i) => i.id));
        }
        for (const g of on) if (!off.some((o) => o.key === g.key)) expect(g.count).toBe(0);
      }),
      propertyParameters({ seed: 20_214, numRuns: 300 }),
    );
  });

  it('shows the same issues under every grouping and sub-grouping, with Show empty groups on and off', () => {
    const all = [
      'none',
      'status',
      'statusType',
      'assignee',
      'priority',
      'label',
      'team',
      { labelGroup: 'g' },
    ] as const;
    const statusIds = new Set(L.statuses.map((status) => status.id));
    const teamIds = new Set(L.teams.map((t) => t.id));
    fc.assert(
      fc.property(issues, fc.boolean(), (list, teamView) => {
        const lookup = { ...L, teamView };
        // M1 shows no issue whose status or team it can't look up, whatever the grouping.
        const expected = list
          .filter((i) => statusIds.has(i.statusId) && teamIds.has(i.teamId))
          .map((i) => i.id)
          .sort();
        for (const grouping of all) {
          for (const subGrouping of all) {
            for (const empty of [false, true]) {
              const groups = groupIssues(
                list,
                state({ grouping, subGrouping, showEmptyGroups: { list: empty, board: empty } }),
                lookup,
                NOW,
              );
              // Sets of ids, not rows: a label can repeat an issue.
              const shown = [...new Set(groups.flatMap((g) => g.issues.map((i) => i.id)))].sort();
              expect(shown).toEqual(expected);
              const inLeaves = new Set(
                leaves(groups).flatMap((g) => g.rows.map((r) => r.issue.id)),
              );
              expect([...inLeaves].sort()).toEqual(expected);
            }
          }
        }
      }),
      propertyParameters({ seed: 20_215, numRuns: 100 }),
    );
  });
});
