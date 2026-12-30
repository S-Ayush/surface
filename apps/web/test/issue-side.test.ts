// SPEC-030 §7: the sidebar's relation sections, read from the replica. The pool is a fake.
import type { ReadonlyPool } from '@surface/sync-client';
import { describe, expect, it } from 'vitest';
import { relationSections } from '../src/features/planning/issue-side.js';

type Row = Record<string, unknown> & { id: string };
const issue = (id: string, number: number): Row => ({
  id,
  number,
  teamId: 'eng',
  statusId: 's1',
  title: `Issue ${String(number)}`,
  deletedAt: null,
});
const relation = (id: string, type: string, sourceId: string, targetId: string): Row => ({
  id,
  type,
  sourceId,
  targetId,
});
const tables: Record<string, readonly Row[]> = {
  Team: [{ id: 'eng', key: 'ENG' }],
  WorkflowStatus: [{ id: 's1', name: 'Todo', category: 'unstarted', color: 'gray' }],
  Issue: [issue('i1', 1), issue('i2', 2), issue('i3', 3)],
  IssueRelation: [
    relation('r1', 'blocks', 'i2', 'i1'),
    relation('r2', 'duplicate', 'i3', 'i1'),
    // The other side isn't in the replica: an issue the viewer can't see.
    relation('r3', 'related', 'i1', 'secret'),
  ],
};
const rows = (model: { name: string }) => tables[model.name] ?? [];
const pool = {
  all: (model: { name: string }) => [...rows(model)],
  get: (model: { name: string }, id: string) => rows(model).find((row) => row.id === id),
} as unknown as ReadonlyPool;

describe('relationSections', () => {
  const sections = relationSections(pool, 'i1');

  it('lists a blocker under Blocked by and removes it from this issue', () => {
    expect(sections.blocked_by.map((r) => r.other.identifier)).toEqual(['ENG-2']);
    expect(sections.blocked_by[0]?.remove).toEqual({
      issue: 'i1',
      type: 'blocked_by',
      target: 'i2',
    });
  });

  it('lists a duplicate of this issue under Duplicate and removes it from its own side', () => {
    expect(sections.duplicate[0]?.remove).toEqual({
      issue: 'i3',
      type: 'duplicate',
      target: 'i1',
    });
  });

  it('shows nothing of an issue the viewer cannot see (AC-8)', () => {
    expect(sections.related).toEqual([]);
  });
});
