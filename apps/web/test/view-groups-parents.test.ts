// SPEC-020 §3.10, SPEC-030 (PLAN-034): "Group by Parent issue" lists the live issues that have a
// live sub-issue, by identifier and title; the pool is a fake.
import type { ReadonlyPool } from '@surface/sync-client';
import { describe, expect, it } from 'vitest';
import { readGroupLookups } from '../src/features/issues/view-groups.js';

type Row = Record<string, unknown> & { id: string };

const issue = (
  id: string,
  number: number | null,
  parentId: string | null,
  extra: Partial<Row> = {},
) => ({
  id,
  number,
  title: `Title ${id}`,
  teamId: 'eng',
  parentId,
  deletedAt: null,
  ...extra,
});

function poolOf(issues: readonly Row[]): ReadonlyPool {
  const tables: Record<string, readonly Row[]> = {
    Team: [{ id: 'eng', key: 'ENG', name: 'Engineering' }],
    Issue: issues,
  };
  const rows = (model: { name: string }) => tables[model.name] ?? [];
  return {
    all: (model: { name: string }) => [...rows(model)],
    get: (model: { name: string }, id: string) => rows(model).find((row) => row.id === id),
  } as unknown as ReadonlyPool;
}

const SCOPE = { kind: 'team', teamId: 'eng' } as const;
const parentsOf = (issues: readonly Row[]) => readGroupLookups(poolOf(issues), SCOPE).parents;

describe('the parents "Group by Parent issue" lists', () => {
  it('are the issues with a sub-issue, named by identifier and title', () => {
    expect(parentsOf([issue('a', 7, null), issue('b', 8, 'a'), issue('c', 9, null)])).toEqual([
      { id: 'a', teamId: 'eng', number: 7, name: 'ENG-7 Title a' },
    ]);
  });

  it('leave out a parent that is deleted, and one whose sub-issues are all deleted', () => {
    const gone = { deletedAt: '2026-12-01T00:00:00.000Z' };
    expect(parentsOf([issue('a', 7, null, gone), issue('b', 8, 'a')])).toEqual([]);
    expect(parentsOf([issue('a', 7, null), issue('b', 8, 'a', gone)])).toEqual([]);
  });

  it('leave out a parent whose number has not arrived', () => {
    expect(parentsOf([issue('a', null, null), issue('b', 8, 'a')])).toEqual([]);
  });
});
