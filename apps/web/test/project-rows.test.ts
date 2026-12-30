// PLAN-034 S2, SPEC-034 AC-1: the projects pages list exactly the visible projects from the
// replica, with their teams, members and progress, so they work offline. The pool is a fake that
// holds only the fields `readProjectList` reads.
import type { SyncStore } from '@surface/sync-client';
import { describe, expect, it } from 'vitest';
import { readProjectList } from '../src/features/planning/project-rows.js';

type Row = Record<string, unknown> & { id: string };

function poolOf(tables: Record<string, readonly Row[]>) {
  const rows = (model: { name: string }) => tables[model.name] ?? [];
  return {
    all: (model: { name: string }) => [...rows(model)],
    get: (model: { name: string }, id: string) => rows(model).find((row) => row.id === id),
  } as unknown as SyncStore['pool'];
}

const ENG: Row = {
  id: 'eng',
  key: 'ENG',
  name: 'Engineering',
  estimateScale: 'off',
  estimateCountUnestimatedAsOne: false,
};
const DES: Row = { ...ENG, id: 'des', key: 'DES', name: 'Design' };
const status = (id: string, category: string): Row => ({ id, category });
const project = (id: string, fields: Partial<Row> = {}): Row => ({
  id,
  name: id,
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
  ...fields,
});
const issue = (
  id: string,
  projectId: string | null,
  statusId: string,
  fields: Partial<Row> = {},
): Row => ({
  id,
  projectId,
  statusId,
  teamId: 'eng',
  estimate: null,
  deletedAt: null,
  ...fields,
});

describe('readProjectList', () => {
  const pool = poolOf({
    Team: [ENG, DES],
    User: [
      { id: 'u1', displayName: 'Ada', active: true },
      { id: 'u2', displayName: 'Bo', active: false },
    ],
    WorkflowStatus: [
      status('todo', 'unstarted'),
      status('doing', 'started'),
      status('done', 'completed'),
    ],
    Project: [
      project('shown', { leadId: 'u2' }),
      project('trashed', { deletedAt: '2026-12-02T00:00:00.000Z' }),
      project('archived', { archivedAt: '2026-12-02T00:00:00.000Z' }),
      project('shared'),
    ],
    ProjectTeam: [{ id: 'l1', projectId: 'shared', teamId: 'des' }],
    ProjectMember: [{ id: 'm1', projectId: 'shared', userId: 'u1' }],
    Issue: [
      issue('i1', 'shown', 'done'),
      issue('i2', 'shown', 'doing'),
      issue('i3', 'shown', 'todo'),
      issue('i4', 'shown', 'done', { deletedAt: '2026-12-02T00:00:00.000Z' }),
      issue('i5', null, 'done'),
    ],
  });
  const { rows, lookups, teamKeys } = readProjectList(pool);
  const byId = (id: string) => rows.find((row) => row.id === id);

  it('lists the projects that are not deleted or archived, and no others', () => {
    expect(rows.map((row) => row.id)).toEqual(['shown', 'shared']);
  });

  it('puts the lead team and every other team of a project in its teams, and names its members', () => {
    expect(byId('shown')?.teamIds).toEqual(['eng']);
    expect(byId('shared')?.teamIds).toEqual(['eng', 'des']);
    expect(byId('shared')?.memberIds).toEqual(['u1']);
  });

  it('computes progress from the project’s live issues: completed share of its scope', () => {
    // done, doing and todo count; the deleted issue and the issue of no project do not.
    expect(byId('shown')?.percent).toBe(33);
    expect(byId('shared')?.percent).toBeNull();
  });

  it('counts the project’s live issues', () => {
    expect(byId('shown')?.issueCount).toBe(3);
    expect(byId('shared')?.issueCount).toBe(0);
  });

  it('keeps a deactivated user as one, so a lead group can say so', () => {
    expect(lookups.users).toEqual([
      { id: 'u1', displayName: 'Ada', deactivated: false },
      { id: 'u2', displayName: 'Bo', deactivated: true },
    ]);
    expect(teamKeys).toEqual({ eng: 'ENG', des: 'DES' });
  });
});
