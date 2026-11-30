// PLAN-021 S3 (SPEC-021 AC-42): for generated issues, a filter matches the server row
// (`IssueSummary`, through `issueFilterRowOfSummary`) exactly when it matches the replica row of the
// same issue. NOT RUN (the M2 test pause). 200 cases, fixed seed.
import { propertyParameters } from '@surface/config/properties';
import {
  filterIssues,
  ISSUE_FILTER_FIELDS,
  issueFieldGetter,
  type Filter,
  type FilterContext,
  type IssueFilterRow,
} from '@surface/domain';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { issueFilterRowOfSummary, summaryCategories } from './issue-filter-row.js';
import type { IssueSummary } from './ops/issue.js';

const CTX: FilterContext = {
  now: Date.parse('2026-11-30T12:00:00.000Z'),
  timeZone: 'UTC',
  me: null,
};
const uuid = (n: number) => `0192f0c1-7e5a-7b3c-9d4e-${n.toString(16).padStart(12, '0')}`;
const CATEGORIES = ['triage', 'backlog', 'unstarted', 'started', 'completed', 'canceled'] as const;
const instant = fc
  .integer({ min: Date.parse('2026-01-01T00:00:00Z'), max: Date.parse('2026-12-31T00:00:00Z') })
  .map((ms) => new Date(ms).toISOString());
const maybe = <T>(a: fc.Arbitrary<T>) => fc.option(a, { nil: null });

const issue = fc.record({
  number: fc.integer({ min: 1, max: 5000 }),
  team: fc.nat({ max: 3 }),
  title: fc.string({ maxLength: 20 }),
  status: fc.nat({ max: 5 }),
  priority: fc.integer({ min: 0, max: 4 }),
  assignee: maybe(fc.nat({ max: 3 })),
  creator: fc.nat({ max: 3 }),
  labels: fc.uniqueArray(fc.nat({ max: 4 }), { maxLength: 3 }),
  estimate: maybe(fc.integer({ min: 0, max: 8 })),
  dueDate: maybe(fc.constantFrom('2026-11-29', '2026-11-30', '2026-12-05')),
  createdAt: instant,
  updatedAt: instant,
  startedAt: maybe(instant),
  canceledAt: maybe(instant),
  completedAt: maybe(instant),
  archivedAt: maybe(instant),
});

type Generated = typeof issue extends fc.Arbitrary<infer T> ? T : never;

function rowOf(g: Generated): IssueFilterRow {
  return {
    teamId: uuid(g.team),
    number: g.number,
    title: g.title,
    statusId: uuid(100 + g.status),
    priority: g.priority,
    assigneeId: g.assignee === null ? null : uuid(200 + g.assignee),
    creatorId: uuid(200 + g.creator),
    labelIds: g.labels.map((l) => uuid(300 + l)),
    estimate: g.estimate,
    dueDate: g.dueDate,
    createdAt: g.createdAt,
    updatedAt: g.updatedAt,
    startedAt: g.startedAt,
    canceledAt: g.canceledAt,
    completedAt: g.completedAt,
    archivedAt: g.archivedAt,
  };
}

/** The summary the server builds for the row: identifier, status, people and labels expanded. */
function summaryOf(g: Generated): IssueSummary {
  return {
    id: uuid(900),
    identifier: `K${g.team}-${g.number}`,
    teamKey: `K${g.team}`,
    title: g.title,
    status: { id: uuid(100 + g.status), name: 's', category: CATEGORIES[g.status] ?? 'backlog' },
    priority: g.priority,
    assignee: g.assignee === null ? null : { id: uuid(200 + g.assignee), name: 'a' },
    labels: g.labels.map((l) => ({ id: uuid(300 + l), name: 'l', color: 'red' })),
    estimate: g.estimate,
    dueDate: g.dueDate,
    createdAt: g.createdAt,
    updatedAt: g.updatedAt,
    completedAt: g.completedAt,
    archivedAt: g.archivedAt,
    deletedAt: null,
    deletedBy: null,
    url: 'https://surface.test/issue/x',
    sortOrder: 'a0',
    teamId: uuid(g.team),
    creator: { id: uuid(200 + g.creator), name: 'c' },
    startedAt: g.startedAt,
    canceledAt: g.canceledAt,
  };
}

const leaves = Object.keys(ISSUE_FILTER_FIELDS);

describe('issueFilterRowOfSummary (property)', () => {
  it('reads every filter field the same as the replica row of the same issue', () => {
    fc.assert(
      fc.property(issue, (g) => {
        const row = rowOf(g);
        const summary = summaryOf(g);
        const categoryOf = (id: string) => {
          const n = Number.parseInt(id.slice(-12), 16) - 100;
          return CATEGORIES[n];
        };
        const fromReplica = issueFieldGetter(categoryOf);
        const fromSummary = issueFieldGetter(summaryCategories([summary]));
        const read = issueFilterRowOfSummary(summary);
        for (const field of leaves)
          expect(fromSummary(read, field), field).toEqual(fromReplica(row, field));
      }),
      propertyParameters({ numRuns: 200, seed: 21_042 }),
    );
  });

  it('matches the same generated filters as the replica row', () => {
    const filter = fc.oneof(
      fc
        .integer({ min: 0, max: 4 })
        .map((v): Filter => ({ field: 'priority', op: 'lte', value: v })),
      fc.boolean().map((v): Filter => ({ field: 'assignee', op: 'exists', value: v })),
      fc
        .constantFrom(...CATEGORIES)
        .map((v): Filter => ({ field: 'status.category', op: 'eq', value: v })),
      fc
        .nat({ max: 4 })
        .map((l): Filter => ({ field: 'labels', op: 'in', value: [uuid(300 + l)] })),
      fc
        .integer({ min: 1, max: 5000 })
        .map((v): Filter => ({ field: 'number', op: 'gte', value: v })),
      fc.boolean().map((v): Filter => ({ field: 'startedAt', op: 'exists', value: v })),
    );
    fc.assert(
      fc.property(issue, filter, (g, f) => {
        const row = rowOf(g);
        const summary = summaryOf(g);
        const categoryOf = (id: string) => CATEGORIES[Number.parseInt(id.slice(-12), 16) - 100];
        const a = filterIssues([row], f, CTX, categoryOf).length;
        const b = filterIssues(
          [issueFilterRowOfSummary(summary)],
          f,
          CTX,
          summaryCategories([summary]),
        ).length;
        expect(b).toBe(a);
      }),
      propertyParameters({ numRuns: 200, seed: 21_043 }),
    );
  });
});
