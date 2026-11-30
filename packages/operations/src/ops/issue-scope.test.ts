// PLAN-021 S3 (SPEC-021 AC-38, E49; §5.4 item 7): `scope` is a Filter validated on its own with the
// same limits as `filter`, taken by `issue.list` and `issue.count` only. `issue.groupBy` (and the
// reads that have no such input, like `issue.listDeleted`) drop it, so it never reaches a handler.
// NOT RUN (the M2 test pause).
import { FILTER_LIMITS, type Filter } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import { issueListDeleted } from './issue-lifecycle.js';
import { IssueSummarySchema, issueCount, issueGroupBy, issueList } from './issue.js';

const leaf: Filter = { field: 'priority', op: 'lte', value: 2 };

/** `levels` nested groups around one leaf: the deepest group sits at depth `levels - 1`. */
function nested(levels: number): Filter {
  let node: Filter = leaf;
  for (let i = 0; i < levels; i++) node = i % 2 === 0 ? { and: [node] } : { or: [node] };
  return node;
}
const nodes = (n: number): Filter => ({ and: Array.from({ length: n - 1 }, () => leaf) });

describe('scope on issue.list and issue.count', () => {
  for (const operation of [issueList, issueCount]) {
    describe(operation.name, () => {
      it('accepts a scope at 8 levels and at 200 nodes', () => {
        expect(operation.input.safeParse({ scope: nested(FILTER_LIMITS.maxDepth) }).success).toBe(
          true,
        );
        expect(operation.input.safeParse({ scope: nodes(FILTER_LIMITS.maxNodes) }).success).toBe(
          true,
        );
      });

      it('refuses 9 levels and 201 nodes as INVALID_INPUT on scope, with filter’s messages', () => {
        for (const tooBig of [nested(9), nodes(201)]) {
          const asScope = operation.input.safeParse({ scope: tooBig });
          const asFilter = operation.input.safeParse({ filter: tooBig });
          expect(asScope.success).toBe(false);
          expect(asFilter.success).toBe(false);
          if (!asScope.success && !asFilter.success) {
            expect(asScope.error.issues[0]?.path).toEqual(['scope']);
            expect(asScope.error.issues[0]?.message).toBe(asFilter.error.issues[0]?.message);
          }
        }
      });

      it('checks filter and scope separately (E49): each at its limit is valid together', () => {
        const input = { filter: nested(8), scope: nested(8) };
        expect(operation.input.safeParse(input).success).toBe(true);
        expect(operation.input.safeParse({ ...input, scope: nested(9) }).success).toBe(false);
        expect(operation.input.safeParse({ ...input, filter: nested(9) }).success).toBe(false);
      });

      it('refuses a scope that is not a filter', () => {
        expect(operation.input.safeParse({ scope: { and: 'x' } }).success).toBe(false);
        expect(operation.input.safeParse({ scope: { field: 'team' } }).success).toBe(false);
      });

      it('has an example that uses scope', () => {
        expect(operation.examples.some((e) => 'scope' in e)).toBe(true);
        for (const example of operation.examples) {
          expect(operation.input.safeParse(example).success).toBe(true);
        }
      });
    });
  }
});

describe('reads that do not take scope', () => {
  it('drops scope from issue.groupBy and issue.listDeleted, never passing it on', () => {
    const scope: Filter = { field: 'team', op: 'eq', value: 'ENG' };
    expect(issueGroupBy.input.parse({ by: 'team', scope })).not.toHaveProperty('scope');
    expect(issueListDeleted.input.parse({ scope })).not.toHaveProperty('scope');
  });
});

describe('issue.groupBy by team', () => {
  it('accepts team and says so in its message and description', () => {
    expect(issueGroupBy.input.safeParse({ by: 'team' }).success).toBe(true);
    const bad = issueGroupBy.input.safeParse({ by: 'nope' });
    expect(bad.success).toBe(false);
    if (!bad.success) {
      expect(bad.error.issues[0]?.message).toBe(
        'Group by status, assignee, priority, label or team',
      );
    }
    expect(issueGroupBy.description).toContain('team');
    expect(issueGroupBy.summary.length).toBeLessThanOrEqual(80);
    expect(issueGroupBy.examples.some((e) => e.by === 'team')).toBe(true);
  });
});

describe('IssueSummary output fields', () => {
  const summary = {
    id: '0192f0c1-7e5a-7b3c-9d4e-0000000000b1',
    identifier: 'ENG-1',
    teamKey: 'ENG',
    title: 'Fix login',
    status: {
      id: '0192f0c1-7e5a-7b3c-9d4e-0000000000c1',
      name: 'Todo',
      category: 'unstarted',
    },
    priority: 1,
    assignee: null,
    labels: [],
    estimate: null,
    dueDate: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    completedAt: null,
    archivedAt: null,
    deletedAt: null,
    deletedBy: null,
    url: 'https://surface.test/issue/ENG-1/fix-login',
    sortOrder: 'a0',
    teamId: '0192f0c1-7e5a-7b3c-9d4e-0000000000e1',
    creator: { id: '0192f0c1-7e5a-7b3c-9d4e-0000000000ad', name: 'Ada' },
    startedAt: null,
    canceledAt: null,
  };

  it('carries sortOrder, teamId, creator, startedAt and canceledAt', () => {
    expect(IssueSummarySchema.safeParse(summary).success).toBe(true);
    for (const field of ['sortOrder', 'teamId', 'creator', 'startedAt', 'canceledAt']) {
      const without: Record<string, unknown> = { ...summary };
      delete without[field];
      expect(IssueSummarySchema.safeParse(without).success, field).toBe(false);
    }
  });
});
