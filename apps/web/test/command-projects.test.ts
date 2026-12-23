// PLAN-034 S5, SPEC-034 AC-6: projects are found by name in the command menu, alone after the `p `
// prefix, and only the ones the replica holds (a private team's projects are never there for
// non-members). The pool is a fake.
import type { SyncStore } from '@surface/sync-client';
import { describe, expect, it, vi } from 'vitest';
import type { Command } from '../src/command-menu/model.js';
import { collect, rankCommands } from '../src/command-menu/ranking.js';
import { projectsSource } from '../src/command-menu/sources/projects.js';
import { context, noBoost } from './command-fixtures.js';

type Row = Record<string, unknown> & { id: string };

function poolOf(tables: Record<string, readonly Row[]>) {
  const rows = (model: { name: string }) => tables[model.name] ?? [];
  return {
    all: (model: { name: string }) => [...rows(model)],
    get: (model: { name: string }, id: string) => rows(model).find((row) => row.id === id),
  } as unknown as SyncStore['pool'];
}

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

const pool = poolOf({
  Team: [
    {
      id: 'eng',
      key: 'ENG',
      name: 'Engineering',
      estimateScale: 'off',
      estimateCountUnestimatedAsOne: false,
    },
  ],
  Project: [project('p1', 'Planning overhaul'), project('p2', 'Payments')],
});
const navigate = vi.fn();
const ctx = context({ navigate, store: { pool } as unknown as SyncStore });
const settings: Command = { id: 'settings', title: 'Plan settings', section: 'settings' };
const commands = [...collect([projectsSource], ctx), settings];
const ids = (query: string) =>
  rankCommands(commands, query, ctx, noBoost).flatMap((s) => s.items.map((i) => i.command.id));

describe('projects in the command menu', () => {
  it('stay out of the empty menu', () => {
    expect(ids('')).toEqual(['settings']);
  });

  it('are found by name next to the other commands for a typed query', () => {
    expect(ids('plan')).toEqual(expect.arrayContaining(['project:p1', 'settings']));
    expect(ids('plan')).not.toContain('project:p2');
  });

  it('are the only entries after the p prefix, and all of them for "p "', () => {
    expect(ids('p plan')).toEqual(['project:p1']);
    expect(ids('p ').sort()).toEqual(['project:p1', 'project:p2']);
  });

  it('open the project page', () => {
    void commands.find((c) => c.id === 'project:p2')?.run?.(ctx);
    expect(navigate).toHaveBeenCalledWith('/project/p2');
  });

  it('are absent without a store or without navigation', () => {
    expect(collect([projectsSource], context({ navigate }))).toEqual([]);
    expect(collect([projectsSource], context({ store: { pool } as unknown as SyncStore }))).toEqual(
      [],
    );
  });
});
