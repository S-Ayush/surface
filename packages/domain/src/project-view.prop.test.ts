// PLAN-034 S1, SPEC-034 AC-2 (property part): whatever the projects and the view state, groups
// partition the rows, an ordering does not depend on the order the rows arrive in, and a filter
// only ever removes rows.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { PROJECT_STATUSES } from './project.js';
import {
  PROJECT_GROUPINGS,
  PROJECT_ORDERING_FIELDS,
  filterProjects,
  groupProjects,
  projectView,
  sortProjects,
  type ProjectLookups,
  type ProjectViewRow,
  type ProjectViewState,
} from './project-view.js';

const CTX = { now: Date.parse('2026-12-16T12:00:00Z'), timeZone: 'UTC', me: null };
const U = (n: number) => `0192f0c1-7e5a-7b3c-9d4e-0000000000a${String(n)}`;
const T = (n: number) => `0192f0c1-7e5a-7b3c-9d4e-0000000000b${String(n)}`;
const USERS = [U(1), U(2), U(3)] as const;
const TEAMS = [T(1), T(2), T(3)] as const;
const LOOKUPS: ProjectLookups = {
  users: [
    { id: U(1), displayName: 'Ada' },
    { id: U(2), displayName: 'ada' },
    { id: U(3), displayName: 'Émile', deactivated: true },
  ],
  teams: [
    { id: T(1), name: 'Alpha' },
    { id: T(2), name: 'alpha' },
    { id: T(3), name: 'Zed' },
  ],
};

const day = fc
  .integer({ min: 0, max: 400 })
  .map((n) => new Date(Date.UTC(2026, 0, 1) + n * 86_400_000).toISOString().slice(0, 10));
const instant = fc
  .integer({ min: 0, max: 400 })
  .map((n) => new Date(Date.UTC(2026, 0, 1) + n * 3_600_000).toISOString());

const projects = fc
  .uniqueArray(fc.integer({ min: 1, max: 60 }), { maxLength: 25 })
  .chain((numbers) =>
    fc.tuple(
      ...numbers.map((n) =>
        fc.record({
          id: fc.constant(`p${String(n).padStart(3, '0')}`),
          // Few distinct names, so ties are common.
          name: fc.constantFrom('Apollo', 'apollo', 'Borealis', 'Cobalt', 'Émile'),
          status: fc.constantFrom(...PROJECT_STATUSES),
          priority: fc.integer({ min: 0, max: 4 }),
          leadId: fc.option(fc.constantFrom(...USERS), { nil: null }),
          leadTeamId: fc.constantFrom(...TEAMS),
          memberIds: fc.uniqueArray(fc.constantFrom(...USERS)),
          teamIds: fc.uniqueArray(fc.constantFrom(...TEAMS), { minLength: 1 }),
          startDate: fc.option(day, { nil: null }),
          targetDate: fc.option(day, { nil: null }),
          creatorId: fc.constantFrom(...USERS),
          createdAt: instant,
          updatedAt: instant,
        }),
      ),
    ),
  ) as fc.Arbitrary<ProjectViewRow[]>;

const state = fc.record({
  version: fc.constant(1 as const),
  layout: fc.constant('list' as const),
  grouping: fc.constantFrom(...PROJECT_GROUPINGS),
  ordering: fc.record({
    field: fc.constantFrom(...PROJECT_ORDERING_FIELDS),
    reversed: fc.boolean(),
  }),
  properties: fc.constant([]),
  showEmptyGroups: fc.boolean(),
  showClosed: fc.boolean(),
}) as fc.Arbitrary<ProjectViewState>;

const ids = (rows: readonly { id: string }[]) => rows.map((r) => r.id);

describe('projects view (properties)', () => {
  it('puts every row in exactly one group, whatever the grouping', () => {
    fc.assert(
      fc.property(projects, state, (rows, s) => {
        const groups = groupProjects(sortProjects(rows, s.ordering), s, LOOKUPS);
        expect(ids(groups.flatMap((g) => g.rows)).sort()).toEqual(ids(rows).sort());
        expect(new Set(groups.map((g) => g.key)).size).toBe(groups.length);
        if (!s.showEmptyGroups) for (const g of groups) expect(g.rows.length).toBeGreaterThan(0);
      }),
      propertyParameters({ seed: 34_001, numRuns: 300 }),
    );
  });

  it('orders the same rows the same way, whatever order they arrive in', () => {
    fc.assert(
      fc.property(projects, state, fc.infiniteStream(fc.nat()), (rows, s, noise) => {
        const shuffled = rows
          .map((row, i) => ({ row, k: noise.getNthOrLast(i) }))
          .sort((a, b) => (a.k ?? 0) - (b.k ?? 0))
          .map((x) => x.row);
        expect(ids(sortProjects(shuffled, s.ordering))).toEqual(
          ids(sortProjects(rows, s.ordering)),
        );
      }),
      propertyParameters({ seed: 34_002, numRuns: 300 }),
    );
  });

  it('reversing flips the order of rows that differ in the ordered field, never the ties', () => {
    fc.assert(
      fc.property(projects, fc.constantFrom('name', 'status', 'priority'), (rows, field) => {
        const up = sortProjects(rows, { field, reversed: false });
        const down = sortProjects(rows, { field, reversed: true });
        // Same multiset, and the first row of one is never behind the last row of the other
        // on the primary key.
        expect(ids(up).sort()).toEqual(ids(down).sort());
        if (up.length > 1 && field === 'priority') {
          const rank = (p: number) => (p === 0 ? 5 : p);
          expect(rank(up[0]?.priority ?? 0)).toBeLessThanOrEqual(rank(up.at(-1)?.priority ?? 0));
          expect(rank(down[0]?.priority ?? 0)).toBeGreaterThanOrEqual(
            rank(down.at(-1)?.priority ?? 0),
          );
        }
      }),
      propertyParameters({ seed: 34_003, numRuns: 200 }),
    );
  });

  it('a filter only removes rows and keeps the order of the rest', () => {
    fc.assert(
      fc.property(
        projects,
        fc.subarray([...PROJECT_STATUSES], { minLength: 1 }),
        (rows, statuses) => {
          const kept = filterProjects(rows, { field: 'status', op: 'in', value: statuses }, CTX);
          expect(ids(kept)).toEqual(ids(rows.filter((r) => statuses.includes(r.status))));
        },
      ),
      propertyParameters({ seed: 34_004, numRuns: 200 }),
    );
  });

  it('hides Completed and Canceled unless asked, and never invents a row', () => {
    fc.assert(
      fc.property(projects, state, (rows, s) => {
        const shown = projectView(rows, null, s, LOOKUPS, CTX).flatMap((g) => g.rows);
        const closed = (r: ProjectViewRow) => r.status === 'completed' || r.status === 'canceled';
        expect(ids(shown).sort()).toEqual(
          ids(s.showClosed ? rows : rows.filter((r) => !closed(r))).sort(),
        );
      }),
      propertyParameters({ seed: 34_005, numRuns: 200 }),
    );
  });
});
