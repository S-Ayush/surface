// SPEC-042 §4.6, AC-4: the client's lists leave Triage issues out, and put them back, for the
// filters the server does. The server half runs the real `listModel`:
// `apps/server/test/shows-triage.prop.test.ts` (the web may not import the server).
import { propertyParameters } from '@surface/config/properties';
import { filterIssues, showsTriage, type Filter } from '@surface/domain';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { passesShowTriage } from '../src/features/filters/filter-eval.js';
import { selectIssues, type ListIssue } from '../src/features/issues/list-model.js';

const TRIAGE = '00000000-0000-4000-8000-000000000001';
const TODO = '00000000-0000-4000-8000-000000000002';
const DONE = '00000000-0000-4000-8000-000000000003';

const STATUSES = [
  { id: TRIAGE, name: 'Triage', category: 'triage' as const, position: 'a0' },
  { id: TODO, name: 'Todo', category: 'unstarted' as const, position: 'a1' },
  { id: DONE, name: 'Done', category: 'completed' as const, position: 'a2' },
];

// The client filters on ids: a name is resolved before it gets there.
const statusRef = fc.constantFrom(TRIAGE, TODO, DONE);
const categoryName = fc.constantFrom('triage', 'unstarted', 'completed');
const negated = fc.constantFrom('eq' as const, 'neq' as const);
const condition: fc.Arbitrary<Filter> = fc.oneof(
  fc.record({ field: fc.constant('status.category' as const), op: negated, value: categoryName }),
  fc.record({
    field: fc.constant('status.category' as const),
    op: fc.constant('in' as const),
    value: fc.array(categoryName, { minLength: 1, maxLength: 2 }),
  }),
  fc.record({ field: fc.constant('status' as const), op: negated, value: statusRef }),
  fc.record({
    field: fc.constant('status' as const),
    op: fc.constant('in' as const),
    value: fc.array(statusRef, { minLength: 1, maxLength: 2 }),
  }),
);
const { filter } = fc.letrec<{ filter: Filter }>((tie) => ({
  filter: fc.oneof(
    { depthSize: 'small', withCrossShrink: true },
    condition,
    fc.array(tie('filter'), { minLength: 1, maxLength: 3 }).map((and) => ({ and })),
    fc.array(tie('filter'), { minLength: 1, maxLength: 3 }).map((or) => ({ or })),
  ),
}));

const issue = (id: number, statusId: string): ListIssue => ({
  id: `i${String(id)}`,
  teamId: 't1',
  number: id,
  title: 'x',
  statusId,
  priority: 0,
  assigneeId: null,
  creatorId: 'u1',
  labelIds: [],
  estimate: null,
  dueDate: null,
  archivedAt: null,
  deletedAt: null,
  createdAt: '2026-12-30T00:00:00.000Z',
  updatedAt: '2026-12-30T00:00:00.000Z',
});

describe('Triage issues in lists (SPEC-042 §4.6)', () => {
  it('AC-4 client and server agree: hidden unless the filter names Triage', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom(TRIAGE, TODO, DONE), { maxLength: 8 }),
        fc.option(filter, { nil: undefined }),
        (statusIds, chosen) => {
          const all = statusIds.map((statusId, n) => issue(n, statusId));
          const categoryOf = (id: string) => STATUSES.find((s) => s.id === id)?.category;
          const matching =
            chosen === undefined
              ? all
              : filterIssues(
                  all.map((row) => ({
                    ...row,
                    startedAt: null,
                    completedAt: null,
                    canceledAt: null,
                  })),
                  chosen,
                  { now: 0, timeZone: 'UTC', me: 'u1' },
                  categoryOf,
                );
          const passes =
            chosen === undefined
              ? undefined
              : ({
                  kind: 'ok',
                  parts: [chosen],
                  ctx: { now: 0, timeZone: 'UTC', me: 'u1' },
                } as const);
          const client = selectIssues(
            { kind: 'team', teamId: 't1' },
            'active',
            matching,
            STATUSES,
            passesShowTriage(passes, STATUSES),
          );
          // The shared rule, which the server's `listModel` follows too.
          const server = showsTriage(chosen, STATUSES)
            ? matching
            : matching.filter((row) => categoryOf(row.statusId) !== 'triage');
          expect(client.map((row) => row.id)).toEqual(server.map((row) => row.id));
        },
      ),
      propertyParameters({ numRuns: 500, seed: 42_004 }),
    );
  });

  it('AC-4 Created shows them, a profile and Assigned do not', () => {
    const rows = [issue(1, TRIAGE)];
    const created = { kind: 'created', userId: 'u1' } as const;
    expect(selectIssues(created, 'active', rows, STATUSES)).toHaveLength(1);
    expect(selectIssues(created, 'active', rows, STATUSES, false)).toHaveLength(0);
    expect(selectIssues({ kind: 'teams', teamIds: ['t1'] }, 'active', rows, STATUSES)).toHaveLength(
      0,
    );
  });
});
