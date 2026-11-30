// PLAN-021 S3 (SPEC-021 AC-42, §5.4 item 8): a server row (`IssueSummary`) reads the same as the
// replica row of the same issue for every filter field. NOT RUN (the M2 test pause).
import {
  filterIssues,
  ISSUE_FILTER_FIELDS,
  issueFieldGetter,
  type Filter,
  type FilterContext,
  type IssueFilterRow,
} from '@surface/domain';
import { describe, expect, it } from 'vitest';
import { issueFilterRowOfSummary, summaryCategories } from './issue-filter-row.js';
import type { IssueSummary } from './ops/issue.js';

const CTX: FilterContext = {
  now: Date.parse('2026-11-30T12:00:00.000Z'),
  timeZone: 'UTC',
  me: null,
};
const STATUS = '0192f0c1-7e5a-7b3c-9d4e-0000000000c1';
const ADA = '0192f0c1-7e5a-7b3c-9d4e-0000000000ad';
const TEAM = '0192f0c1-7e5a-7b3c-9d4e-0000000000e1';
const BUG = '0192f0c1-7e5a-7b3c-9d4e-0000000000a1';

/** A replica `Issue` row and the summary the server builds for it. */
function pair(): { row: IssueFilterRow; summary: IssueSummary } {
  const row: IssueFilterRow = {
    teamId: TEAM,
    number: 42,
    title: 'Login page flickers',
    statusId: STATUS,
    priority: 2,
    assigneeId: ADA,
    creatorId: ADA,
    labelIds: [BUG],
    estimate: 3,
    dueDate: '2026-12-01',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-02T00:00:00.000Z',
    startedAt: '2026-11-02T00:00:00.000Z',
    canceledAt: null,
    completedAt: null,
    archivedAt: null,
  };
  const summary: IssueSummary = {
    id: '0192f0c1-7e5a-7b3c-9d4e-0000000000b1',
    identifier: 'ENG-42',
    teamKey: 'ENG',
    title: 'Login page flickers',
    status: { id: STATUS, name: 'In progress', category: 'started' },
    priority: 2,
    assignee: { id: ADA, name: 'Ada' },
    labels: [{ id: BUG, name: 'Bug', color: 'red' }],
    estimate: 3,
    dueDate: '2026-12-01',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-02T00:00:00.000Z',
    completedAt: null,
    archivedAt: null,
    deletedAt: null,
    deletedBy: null,
    url: 'https://surface.test/issue/ENG-42/login-page-flickers',
    sortOrder: 'a0',
    teamId: TEAM,
    creator: { id: ADA, name: 'Ada' },
    startedAt: '2026-11-02T00:00:00.000Z',
    canceledAt: null,
  };
  return { row, summary };
}

describe('issueFilterRowOfSummary', () => {
  it('reads every filter field the same from the summary and from the replica row', () => {
    const { row, summary } = pair();
    const categoryOf = (id: string) => (id === STATUS ? 'started' : undefined);
    const get = issueFieldGetter(categoryOf);
    const fromSummary = issueFilterRowOfSummary(summary);
    const viaSummary = issueFieldGetter(summaryCategories([summary]));
    for (const field of Object.keys(ISSUE_FILTER_FIELDS)) {
      expect(viaSummary(fromSummary, field), field).toEqual(get(row, field));
    }
  });

  it('gives null for a missing assignee and keeps a deactivated creator’s id', () => {
    const { summary } = pair();
    const row = issueFilterRowOfSummary({ ...summary, assignee: null });
    expect(row.assigneeId).toBeNull();
    expect(row.creatorId).toBe(ADA);
  });

  it('takes the number from the identifier after the last hyphen', () => {
    const { summary } = pair();
    expect(issueFilterRowOfSummary({ ...summary, identifier: 'ENG-1007' }).number).toBe(1007);
  });

  it('matches the same filters as the replica row, including status.category', () => {
    const { row, summary } = pair();
    const filters: Filter[] = [
      { field: 'status.category', op: 'eq', value: 'started' },
      { field: 'status.category', op: 'eq', value: 'completed' },
      { field: 'labels', op: 'in', value: [BUG] },
      { field: 'assignee', op: 'exists', value: true },
      { field: 'canceledAt', op: 'exists', value: false },
      { field: 'number', op: 'gte', value: 42 },
      { field: 'dueDate', op: 'lt', value: '2026-12-02' },
    ];
    const fromSummary = issueFilterRowOfSummary(summary);
    for (const filter of filters) {
      const a = filterIssues([row], filter, CTX, (id) => (id === STATUS ? 'started' : undefined));
      const b = filterIssues([fromSummary], filter, CTX, summaryCategories([summary]));
      expect(b.length, JSON.stringify(filter)).toBe(a.length);
    }
  });

  it('gives no category for a status no summary carries, like a replica without the status', () => {
    const { summary } = pair();
    expect(summaryCategories([summary])('0192f0c1-7e5a-7b3c-9d4e-0000000000ff')).toBeUndefined();
  });
});
