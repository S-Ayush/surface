// PLAN-034 S5, SPEC-034 §3 and E-4: `G` `C` finds the active cycle of a team with cycles on, and
// "Open project…" tells two projects of one name apart. The pool is a fake.
import type { SyncStore } from '@surface/sync-client';
import { describe, expect, it } from 'vitest';
import { currentCyclePath, projectChoices } from '../src/features/planning/planning-nav.js';

type Row = Record<string, unknown> & { id: string };

function poolOf(tables: Record<string, readonly Row[]>) {
  const rows = (model: { name: string }) => tables[model.name] ?? [];
  return {
    all: (model: { name: string }) => [...rows(model)],
    get: (model: { name: string }, id: string) => rows(model).find((row) => row.id === id),
  } as unknown as SyncStore['pool'];
}

const team = (id: string, key: string, cyclesEnabled: boolean): Row => ({
  id,
  key,
  name: key,
  cyclesEnabled,
  estimateScale: 'off',
  estimateCountUnestimatedAsOne: false,
});
const cycle = (id: string, teamId: string, number: number, state: string): Row => ({
  id,
  teamId,
  number,
  state,
});
const project = (id: string, name: string, fields: Partial<Row> = {}): Row => ({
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
  ...fields,
});

describe('currentCyclePath', () => {
  const pool = poolOf({
    Team: [team('eng', 'ENG', true), team('des', 'DES', false)],
    Cycle: [
      cycle('c1', 'eng', 1, 'completed'),
      cycle('c2', 'eng', 2, 'active'),
      cycle('c3', 'eng', 3, 'upcoming'),
      cycle('d1', 'des', 1, 'active'),
    ],
  });

  it('opens the active cycle of the team, whatever the case of its key', () => {
    expect(currentCyclePath(pool, 'eng')).toBe('/team/ENG/cycles/2');
  });

  it('has nothing for a team with cycles off, an unknown team or no active cycle', () => {
    expect(currentCyclePath(pool, 'DES')).toBeUndefined();
    expect(currentCyclePath(pool, 'NOPE')).toBeUndefined();
    const idle = poolOf({
      Team: [team('eng', 'ENG', true)],
      Cycle: [cycle('c3', 'eng', 3, 'upcoming')],
    });
    expect(currentCyclePath(idle, 'ENG')).toBeUndefined();
  });
});

describe('projectChoices', () => {
  it('lists projects by name and links to their pages', () => {
    const pool = poolOf({
      Team: [team('eng', 'ENG', true)],
      Project: [project('p2', 'Zeta'), project('p1', 'Alpha')],
    });
    expect(projectChoices(pool).map((p) => [p.title, p.path])).toEqual([
      ['Alpha', '/project/p1'],
      ['Zeta', '/project/p2'],
    ]);
  });

  it('shows the lead team and status of two projects with one name (E-4)', () => {
    const pool = poolOf({
      Team: [team('eng', 'ENG', true), team('des', 'DES', true)],
      Project: [
        project('p1', 'Launch', { leadTeamId: 'eng' }),
        project('p2', 'launch', { leadTeamId: 'des', status: 'planned' }),
        project('p3', 'Other'),
      ],
    });
    expect(projectChoices(pool).map((p) => p.title)).toEqual([
      'launch · DES · Planned',
      'Launch · ENG · In progress',
      'Other',
    ]);
  });

  it('leaves out a trashed or archived project', () => {
    const pool = poolOf({
      Team: [team('eng', 'ENG', true)],
      Project: [
        project('p1', 'Gone', { deletedAt: '2026-12-02T00:00:00.000Z' }),
        project('p2', 'Old', { archivedAt: '2026-12-02T00:00:00.000Z' }),
        project('p3', 'Kept'),
      ],
    });
    expect(projectChoices(pool).map((p) => p.title)).toEqual(['Kept']);
  });
});
