import { describe, expect, it } from 'vitest';
import { memberFilter, mergeMemberIssues } from '../src/features/directory/member-issues.js';
import type { ListIssue } from '../src/features/issues/list-model.js';

const issue = (id: string, title: string): ListIssue => ({
  id,
  number: 1,
  teamId: 't',
  title,
  statusId: 's',
  priority: 0,
  assigneeId: 'u',
  creatorId: 'u',
  labelIds: [],
  estimate: null,
  dueDate: null,
  archivedAt: null,
  deletedAt: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
});

describe('a member’s profile lists', () => {
  it('ask for what they created, whatever its status', () => {
    expect(memberFilter('u', 'created')).toEqual({ field: 'creator', op: 'eq', value: 'u' });
  });

  it('keep the replica’s copy of an issue the server also answered', () => {
    const merged = mergeMemberIssues(
      [issue('a', 'live')],
      [issue('a', 'stale'), issue('b', 'other')],
    );
    expect(merged.map((i) => i.title)).toEqual(['live', 'other']);
  });
});
