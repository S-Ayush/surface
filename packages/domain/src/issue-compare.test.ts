// SPEC-020 AC-3 and E13: each ordering of §3.4, missing values last both ways, reverse flips the
// primary key only, Manual ignores it, and text is English alphabetical, never the machine's language.
import { describe, expect, it } from 'vitest';
import { issue, lookups, status, user } from '../test/support/display-fixtures.js';
import { NAME_COLLATOR, compareIssues, compareNames } from './issue-compare.js';
import type { DisplayIssue } from './issue-groups.js';

const L = {
  statuses: [
    ...lookups().statuses,
    status('s-todo-b', 'Todo', 'unstarted', 'a5', 't2'),
    status('s-triage', 'Triage', 'triage', 'a0'),
  ],
  users: [user('u-ada', 'Ada'), user('u-bob', 'bob'), user('u-cy', 'Cy')],
};

function sorted(
  issues: DisplayIssue[],
  field: Parameters<typeof compareIssues>[0]['field'],
  reversed = false,
): string[] {
  return [...issues].sort(compareIssues({ field, reversed }, L)).map((i) => i.id);
}

describe('compareIssues', () => {
  it('Manual orders by sortOrder, then id, and ignores reversed', () => {
    const list = [
      issue('c', { sortOrder: 'a1' }),
      issue('b', { sortOrder: 'a0' }),
      issue('a', { sortOrder: 'a0' }),
    ];
    expect(sorted(list, 'manual')).toEqual(['a', 'b', 'c']);
    expect(sorted(list, 'manual', true)).toEqual(['a', 'b', 'c']);
  });

  it('compares sortOrder as bytes: an uppercase digit sorts before lowercase', () => {
    const list = [issue('x', { sortOrder: 'a0a' }), issue('y', { sortOrder: 'a0Z' })];
    expect(sorted(list, 'manual')).toEqual(['y', 'x']);
  });

  it('Title is A to Z, case-insensitive; equal titles keep manual order, in both directions', () => {
    const list = [
      issue('1', { title: 'banana', sortOrder: 'a2' }),
      // "Apple" and "APPLE" tie. Their text order says APPLE first; manual order says Apple first.
      issue('2', { title: 'Apple', sortOrder: 'a0' }),
      issue('3', { title: 'APPLE', sortOrder: 'a1' }),
      issue('4', { title: 'cherry' }),
    ];
    expect(sorted(list, 'title')).toEqual(['2', '3', '1', '4']);
    // Reverse flips the title and leaves the tie alone.
    expect(sorted(list, 'title', true)).toEqual(['4', '1', '2', '3']);
  });

  it('Assignee ties keep manual order, in both directions', () => {
    const twins = {
      ...L,
      users: [user('u-big', 'Sam'), user('u-small', 'sam'), user('u-z', 'Zoe')],
    };
    const list = [
      issue('first', { assigneeId: 'u-small', sortOrder: 'a0' }),
      issue('second', { assigneeId: 'u-big', sortOrder: 'a1' }),
      issue('zoe', { assigneeId: 'u-z' }),
    ];
    for (const reversed of [false, true]) {
      const order = [...list].sort(compareIssues({ field: 'assignee', reversed }, twins));
      const ties = order.map((i) => i.id).filter((id) => id !== 'zoe');
      expect(ties).toEqual(['first', 'second']);
    }
  });

  it('Title is alphabetical in English: an accent sorts with its letter, not after z', () => {
    const list = [
      issue('frank', { title: 'Frank' }),
      issue('emile', { title: 'Émile' }),
      issue('zed', { title: 'Zed' }),
      issue('ed', { title: 'Ed' }),
    ];
    expect(sorted(list, 'title')).toEqual(['ed', 'emile', 'frank', 'zed']);
  });

  it('Group names never tie: equal under the collator, the exact text decides', () => {
    const composed = '\u00e9'; // é
    const decomposed = 'e\u0301'; // e + combining acute
    expect(NAME_COLLATOR.compare(composed, decomposed)).toBe(0);
    expect(compareNames(composed, decomposed)).not.toBe(0);
    expect(compareNames('Apple', 'APPLE')).toBe(-compareNames('APPLE', 'Apple'));
  });

  it('The name collator is English, so no machine language can change an order', () => {
    expect(NAME_COLLATOR.resolvedOptions().locale).toBe('en');
  });

  it('Title uses English rules whatever the machine language: Swedish would put ä after z', () => {
    const list = [
      issue('1', { title: 'ä' }),
      issue('2', { title: 'z' }),
      issue('3', { title: 'b' }),
    ];
    expect(sorted(list, 'title')).toEqual(['1', '3', '2']);
  });

  it('Status orders Started, Unstarted, Backlog, Completed, Canceled, then position', () => {
    const list = [
      issue('canceled', { statusId: 's-canceled' }),
      issue('done', { statusId: 's-done' }),
      issue('backlog', { statusId: 's-backlog' }),
      issue('todo', { statusId: 's-todo' }),
      issue('review', { statusId: 's-review' }),
      issue('progress', { statusId: 's-progress' }),
    ];
    expect(sorted(list, 'status')).toEqual([
      'progress',
      'review',
      'todo',
      'backlog',
      'done',
      'canceled',
    ]);
    expect(sorted(list, 'status', true)).toEqual([
      'canceled',
      'done',
      'backlog',
      'todo',
      'review',
      'progress',
    ]);
  });

  it('Status puts an issue whose status is unknown last in both directions', () => {
    const list = [issue('x', { statusId: 'gone' }), issue('a', { statusId: 's-done' })];
    expect(sorted(list, 'status')).toEqual(['a', 'x']);
    expect(sorted(list, 'status', true)).toEqual(['a', 'x']);
  });

  it('Assignee is A to Z by display name, case-insensitive, no assignee last both ways', () => {
    const list = [
      issue('none'),
      issue('cy', { assigneeId: 'u-cy' }),
      issue('bob', { assigneeId: 'u-bob' }),
      issue('ada', { assigneeId: 'u-ada' }),
      issue('gone', { assigneeId: 'u-deleted' }),
    ];
    expect(sorted(list, 'assignee')).toEqual(['ada', 'bob', 'cy', 'gone', 'none']);
    expect(sorted(list, 'assignee', true)).toEqual(['cy', 'bob', 'ada', 'gone', 'none']);
  });

  it('Priority is Urgent to Low with No priority last, ties by updatedAt then number', () => {
    const list = [
      issue('none', { priority: 0 }),
      issue('low', { priority: 4 }),
      issue('urgentOld', { priority: 1, updatedAt: '2026-11-01T00:00:00Z' }),
      issue('urgentNew', { priority: 1, updatedAt: '2026-11-02T00:00:00Z' }),
    ];
    expect(sorted(list, 'priority')).toEqual(['urgentNew', 'urgentOld', 'low', 'none']);
    // Plan choice: No priority is a missing value, so it stays last when reversed.
    expect(sorted(list, 'priority', true)).toEqual(['low', 'urgentNew', 'urgentOld', 'none']);
  });

  it('Last created and Last updated are newest first, manual order on ties', () => {
    const list = [
      issue('old', { createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-05T00:00:00Z' }),
      issue('new', { createdAt: '2026-11-03T00:00:00Z', updatedAt: '2026-11-02T00:00:00Z' }),
      issue('tie', {
        createdAt: '2026-11-03T00:00:00Z',
        updatedAt: '2026-11-02T00:00:00Z',
        sortOrder: 'a1',
      }),
    ];
    expect(sorted(list, 'createdAt')).toEqual(['new', 'tie', 'old']);
    expect(sorted(list, 'createdAt', true)).toEqual(['old', 'new', 'tie']);
    expect(sorted(list, 'updatedAt')).toEqual(['old', 'new', 'tie']);
  });

  it('Due date is soonest first with no date last both ways', () => {
    const list = [
      issue('none'),
      issue('late', { dueDate: '2026-12-31' }),
      issue('soon', { dueDate: '2026-12-01' }),
    ];
    expect(sorted(list, 'dueDate')).toEqual(['soon', 'late', 'none']);
    expect(sorted(list, 'dueDate', true)).toEqual(['late', 'soon', 'none']);
  });

  it('Estimate is largest first by the stored number, none last both ways (E13)', () => {
    // Teams with different scales: 8 on a Fibonacci team, 5 on a linear one, 0 is a real value.
    const list = [
      issue('none'),
      issue('zero', { estimate: 0 }),
      issue('five', { estimate: 5 }),
      issue('eight', { estimate: 8 }),
      issue('odd', { estimate: 6 }),
    ];
    expect(sorted(list, 'estimate')).toEqual(['eight', 'odd', 'five', 'zero', 'none']);
    expect(sorted(list, 'estimate', true)).toEqual(['zero', 'five', 'odd', 'eight', 'none']);
  });

  it('keeps a definite order when every value ties: the id decides', () => {
    const list = [issue('b'), issue('a'), issue('c')];
    for (const field of [
      'title',
      'status',
      'assignee',
      'createdAt',
      'dueDate',
      'estimate',
    ] as const) {
      expect(sorted(list, field, true).length).toBe(3);
      expect(sorted(list, field)).toEqual(['a', 'b', 'c']);
    }
  });
});
