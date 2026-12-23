// PLAN-034 S5, SPEC-034 §7: "Add to project…" and "Add to cycle…" list the choices for the open
// issue and send one issue.update. The store is a fake whose `dispatch` is a spy.
import { issueUpdate } from '@surface/operations';
import type { SyncStore } from '@surface/sync-client';
import { describe, expect, it, vi } from 'vitest';
import { PLANNING_PROPERTY_COMMANDS } from '../src/features/planning/property-commands.js';
import { context } from './command-fixtures.js';

type Row = Record<string, unknown> & { id: string };

function storeOf(tables: Record<string, readonly Row[]>) {
  const rows = (model: { name: string }) => tables[model.name] ?? [];
  const dispatch = vi.fn().mockResolvedValue({ status: 'confirmed' });
  const store = {
    connection: 'online',
    dispatch,
    pool: {
      all: (model: { name: string }) => [...rows(model)],
      get: (model: { name: string }, id: string) => rows(model).find((row) => row.id === id),
    },
  } as unknown as SyncStore;
  return { store, dispatch };
}

const team: Row = {
  id: 'eng',
  key: 'ENG',
  name: 'Engineering',
  estimateScale: 'off',
  estimateCountUnestimatedAsOne: false,
};
const issue: Row = {
  id: 'i1',
  teamId: 'eng',
  number: 7,
  title: 'Fix login',
  statusId: 's1',
  priority: 0,
  assigneeId: null,
  labelIds: [],
  estimate: null,
  dueDate: null,
  archivedAt: null,
  deletedAt: null,
};
const project = (id: string, name: string): Row => ({
  id,
  name,
  icon: null,
  status: 'in_progress',
  priority: 0,
  leadId: null,
  leadTeamId: 'eng',
  startDate: null,
  targetDate: null,
  creatorId: 'u1',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  archivedAt: null,
  deletedAt: null,
});
const cycle = (id: string, teamId: string, number: number, state: string): Row => ({
  id,
  teamId,
  number,
  name: null,
  state,
});

function open(id: string) {
  const command = PLANNING_PROPERTY_COMMANDS.find((c) => c.id === id);
  if (command === undefined || !('picker' in command)) throw new Error(`no picker ${id}`);
  const { store, dispatch } = storeOf({
    Team: [team],
    Issue: [issue],
    Project: [project('p1', 'Launch')],
    Cycle: [
      cycle('c1', 'eng', 1, 'completed'),
      cycle('c2', 'eng', 2, 'active'),
      cycle('c3', 'eng', 3, 'upcoming'),
      cycle('x1', 'other', 1, 'active'),
    ],
  });
  const ctx = context({ store, target: { kind: 'issue', ids: ['i1'], label: 'ENG-7' } });
  return { page: command.picker(ctx), dispatch, command, store };
}

describe('Add to project…', () => {
  it('lists "No project" and each project, under the issue’s chip', () => {
    const { page } = open('prop:issue.project');
    expect(page.chip).toBe('ENG-7 · Fix login');
    expect(page.items().map((item) => item.title)).toEqual(['No project', 'Launch']);
  });

  it('puts the issue in the project, or takes it out', async () => {
    const { page, dispatch } = open('prop:issue.project');
    await page.items()[1]?.run();
    expect(dispatch).toHaveBeenLastCalledWith(issueUpdate, { issue: 'i1', project: 'p1' });
    await page.items()[0]?.run();
    expect(dispatch).toHaveBeenLastCalledWith(issueUpdate, { issue: 'i1', project: null });
  });
});

describe('Add to cycle…', () => {
  it('offers the team’s active and upcoming cycles, not a finished one or another team’s', () => {
    const { page } = open('prop:issue.cycle');
    expect(page.items().map((item) => item.title)).toEqual(['No cycle', 'Cycle 2', 'Cycle 3']);
  });

  it('puts the issue in the cycle', async () => {
    const { page, dispatch } = open('prop:issue.cycle');
    await page.items()[2]?.run();
    expect(dispatch).toHaveBeenLastCalledWith(issueUpdate, { issue: 'i1', cycle: 'c3' });
  });
});

describe('availability', () => {
  it('is for live issues only', () => {
    const { command, store } = open('prop:issue.project');
    expect(command.available?.({ kind: 'issue', ids: ['i1'] }, store)).toBe(true);
    expect(command.available?.({ kind: 'issue', ids: ['missing'] }, store)).toBe(false);
  });
});
