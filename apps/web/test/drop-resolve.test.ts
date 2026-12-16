// PLAN-020 S20 (AC-9): what a drop between board cells sends. NOT RUN (M2 test pause).
import type { DropIssue, DropLookups } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import { resolveDrop } from '../src/features/views/drop-resolve.js';

const issue: DropIssue = {
  teamId: 't1',
  statusId: 's1',
  assigneeId: null,
  priority: 0,
  labelIds: [],
  identifier: 'ENG-1',
};
const lookups: DropLookups = {
  teamView: true,
  statuses: [],
  labels: [],
  users: [],
  memberships: [],
  teams: [{ id: 't1', key: 'ENG', name: 'Engineering' }],
  privateTeamIds: new Set(),
};
const state = { grouping: 'priority', subGrouping: 'none' } as const;

describe('resolveDrop', () => {
  it('sends nothing for a drop into the cell it came from', () => {
    const cell = { columnKey: 'value:0', laneKey: null };
    expect(resolveDrop('i1', issue, state, cell, cell, lookups)).toEqual({ kind: 'same' });
  });

  it('refuses a drop on a column that no longer reads', () => {
    const out = resolveDrop(
      'i1',
      issue,
      state,
      { columnKey: 'value:0', laneKey: null },
      { columnKey: '???', laneKey: null },
      lookups,
    );
    expect(out.kind).toBe('refused');
  });
});
