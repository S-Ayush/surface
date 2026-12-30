// PLAN-021 S18: which issues a view over several teams lists, how it names the teams it shows, and
// the stale values dropped before a save (SPEC-021 §4.4 item 6).
import { Team } from '@surface/domain/model';
import type { ReadonlyPool } from '@surface/sync-client';
import { describe, expect, it } from 'vitest';
import { selectIssues, type ListIssue } from '../src/features/issues/list-model.js';
import { listNames } from '../src/features/views/shown-teams.js';
import { cleanForSave } from '../src/features/views/view-cleanup.js';

const KEPT = '01920000-0000-7000-8000-000000000001';
const GONE = '01920000-0000-7000-8000-000000000002';

const pool = {
  get: (model: unknown, id: string) =>
    model === Team && id === KEPT
      ? { id: KEPT, key: 'ENG', name: 'Engineering', private: false }
      : undefined,
  all: () => [],
} as unknown as ReadonlyPool;

const issue = (id: string, teamId: string): ListIssue => ({
  id,
  teamId,
  number: 1,
  title: id,
  statusId: 's',
  priority: 0,
  assigneeId: null,
  creatorId: 'u',
  labelIds: [],
  estimate: null,
  dueDate: null,
  archivedAt: null,
  deletedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});

describe('a view over several teams', () => {
  it('lists only the issues of the teams it shows', () => {
    const rows = selectIssues(
      { kind: 'teams', teamIds: ['a', 'b'] },
      'active',
      [issue('1', 'a'), issue('2', 'b'), issue('3', 'c')],
      [],
    );
    expect(rows.map((row) => row.id)).toEqual(['1', '2']);
  });

  it('names its teams in a sentence', () => {
    expect(listNames(['Ops'])).toBe('Ops');
    expect(listNames(['Ops', 'Web'])).toBe('Ops and Web');
    expect(listNames(['Ops', 'Web', 'API'])).toBe('Ops, Web and API');
  });
});

describe('before a view is saved', () => {
  it('drops a value the viewer cannot resolve and says so', () => {
    const cleaned = cleanForSave(pool, { field: 'team', op: 'in', value: [KEPT, GONE] });
    expect(cleaned).toEqual({
      filter: { field: 'team', op: 'in', value: [KEPT] },
      note: 'Removed 1 filter value that no longer exists.',
      blocked: false,
    });
  });

  it('keeps a parent issue it does not hold: issues are only partly loaded', () => {
    const filter = { field: 'parent' as const, op: 'in' as const, value: [GONE] };
    expect(cleanForSave(pool, filter)).toEqual({ filter, note: undefined, blocked: false });
  });

  it('blocks the save when a condition is left with no value', () => {
    expect(cleanForSave(pool, { field: 'team', op: 'in', value: [GONE] }).blocked).toBe(true);
  });
});
