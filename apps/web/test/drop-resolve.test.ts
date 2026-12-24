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

  it('sends the project of the column a card is dropped on, and clears it for No project', () => {
    const PROJECT = '01900000-0000-7000-8000-0000000000c1';
    const withProject: DropLookups = {
      ...lookups,
      projects: [{ id: PROJECT, name: 'Website', teamId: 't1' }],
    };
    const grouped = { grouping: 'project', subGrouping: 'none' } as const;
    const none = { columnKey: 'none', laneKey: null };
    const web = { columnKey: `id:${PROJECT}`, laneKey: null };
    expect(resolveDrop('i1', issue, grouped, none, web, withProject)).toEqual({
      kind: 'update',
      input: { issue: 'i1', project: PROJECT },
    });
    expect(resolveDrop('i1', issue, grouped, web, none, withProject)).toEqual({
      kind: 'update',
      input: { issue: 'i1', project: null },
    });
  });

  it('sends the cycle of the column, and says why a finished cycle takes nothing', () => {
    const NOW = '01900000-0000-7000-8000-0000000000d1';
    const OLD = '01900000-0000-7000-8000-0000000000d2';
    const withCycles: DropLookups = {
      ...lookups,
      cycles: [
        { id: NOW, teamId: 't1', name: 'Cycle 3', number: 3, state: 'active' },
        { id: OLD, teamId: 't1', name: 'Cycle 1', number: 1, state: 'completed' },
      ],
    };
    const grouped = { grouping: 'cycle', subGrouping: 'none' } as const;
    const none = { columnKey: 'none', laneKey: null };
    expect(
      resolveDrop(
        'i1',
        issue,
        grouped,
        none,
        { columnKey: `id:${NOW}`, laneKey: null },
        withCycles,
      ),
    ).toEqual({ kind: 'update', input: { issue: 'i1', cycle: NOW } });
    const refused = resolveDrop(
      'i1',
      issue,
      grouped,
      none,
      { columnKey: `id:${OLD}`, laneKey: null },
      withCycles,
    );
    expect(refused).toMatchObject({ kind: 'refused' });
  });
});
