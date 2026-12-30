// SPEC-042 §4.6: which model `issue.list`, `count` and `groupBy` read. The hiding model's SQL
// itself needs Postgres (not run while the testing hold lasts).
import type { Filter } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import type { HandlerContext } from '../src/executor/context.js';
import { listModel } from '../src/handlers/issues/list.js';
import { issueListHidingTriageModel, issueListModel } from '../src/handlers/issues/list-model.js';

const ctx = {
  actor: {
    kind: 'user',
    userId: 'u1',
    memberships: [],
    publicTeams: ['t'],
    syncGroups: [],
    teamScope: null,
  },
  tx: {
    select: () => ({
      from: () => ({
        where: () => Promise.resolve([{ id: 's-triage', name: 'Triage', category: 'triage' }]),
      }),
    }),
  },
} as unknown as HandlerContext;

const read = (filter?: Filter, scopeFilter?: Filter, includeTriage?: boolean) =>
  listModel(ctx, { includeTriage }, { filter, scopeFilter });

describe('Triage issues in issue.list, count and groupBy (SPEC-042 §4.6)', () => {
  it('AC-4 leaves them out unless the filter or the scope names Triage', async () => {
    const priority: Filter = { field: 'priority', op: 'eq', value: 1 };
    const named: Filter = { field: 'status', op: 'in', value: ['triage'] };
    expect(await read()).toBe(issueListHidingTriageModel);
    expect(await read(priority)).toBe(issueListHidingTriageModel);
    expect(await read({ field: 'status.category', op: 'neq', value: 'triage' })).toBe(
      issueListHidingTriageModel,
    );
    expect(await read({ and: [priority, named] })).toBe(issueListModel);
    expect(await read(undefined, { field: 'status', op: 'eq', value: 's-triage' })).toBe(
      issueListModel,
    );
    expect(await read(undefined, undefined, true)).toBe(issueListModel);
  });
});
