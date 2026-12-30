// SPEC-040 §4.5, §7, E-13 (PLAN-040 S6): which rows show, in what order, the sidebar's count and a
// row's words.
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DISPLAY,
  inboxEntries,
  neighbourOf,
  nextWake,
  shortAgo,
  unreadCount,
  whatHappened,
  type InboxRecord,
  type InboxRow,
  type Recorded,
} from '../src/features/inbox/inbox-model.js';

const NOW = new Date('2026-12-30T12:00:00.000Z');
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

const issue: InboxRecord = {
  kind: 'issue',
  identifier: 'ENG-1',
  teamKey: 'ENG',
  title: 'Fix login',
  status: { name: 'Done', category: 'completed' },
  local: true,
};

function item(id: string, fields: Partial<InboxRow> = {}, record = issue): Recorded {
  return {
    record,
    row: {
      id,
      issueId: 'i1',
      projectId: null,
      documentId: null,
      type: 'commented',
      actorId: 'ada',
      commentId: null,
      entries: [],
      eventCount: 1,
      lastEventAt: ago(10),
      readAt: null,
      snoozedUntil: null,
      ...fields,
    },
  };
}

const rows = [
  item('read', { readAt: ago(1), lastEventAt: ago(1) }),
  item('unread', { lastEventAt: ago(5) }),
  item('snoozed', { snoozedUntil: ago(-60), lastEventAt: ago(2) }),
  item('woken', { snoozedUntil: ago(3), lastEventAt: ago(500) }),
  item('gone', {}, { kind: 'hidden' }),
  item('waiting', { lastEventAt: ago(20) }, { kind: 'loading' }),
];
const ids = (...args: Parameters<typeof inboxEntries>) =>
  inboxEntries(...args).map((e) => e.row.id);

describe('the inbox list and its count', () => {
  it('shows newest first, leaving out snoozed rows and records the person cannot see', () => {
    expect(ids(rows, DEFAULT_DISPLAY, NOW)).toEqual(['read', 'woken', 'unread', 'waiting']);
    expect(ids(rows, { ...DEFAULT_DISPLAY, showSnoozed: true }, NOW)).toContain('snoozed');
  });

  it('counts exactly the unread rows it lists', () => {
    const listed = inboxEntries(rows, DEFAULT_DISPLAY, NOW).filter((e) => e.state === 'unread');
    expect(unreadCount(rows, NOW)).toBe(listed.length);
    expect(unreadCount(rows, NOW)).toBe(3);
  });

  it('keeps the open row in place when showing it marked it read', () => {
    const display = { showRead: false, showSnoozed: false, unreadFirst: true };
    expect(ids(rows, display, NOW)).not.toContain('read');
    expect(ids(rows, display, NOW, { id: 'read', unread: true })).toEqual([
      'read',
      'woken',
      'unread',
      'waiting',
    ]);
  });

  it('picks the next row after one leaves, else the previous', () => {
    expect(neighbourOf(['a', 'b', 'c'], 'b')).toBe('c');
    expect(neighbourOf(['a', 'b', 'c'], 'c')).toBe('b');
    expect(neighbourOf(['a'], 'a')).toBeUndefined();
  });

  it('knows when the next snoozed row wakes', () => {
    expect(nextWake(rows, NOW)).toBe(NOW.getTime() + 3_600_000);
  });
});

describe('a row’s words', () => {
  const row = item('n').row;
  const entry = {
    type: 'triage_outcome' as const,
    actorId: 'ada',
    commentId: null,
    statusId: null,
    outcome: 'duplicate' as const,
    at: ago(1),
  };

  it.each([
    [{ type: 'mentioned' }, 'Ada mentioned you'],
    [{ type: 'assigned' }, 'Ada assigned the issue to you'],
    [{ type: 'commented', eventCount: 3 }, 'Ada commented and 2 more'],
    [{ type: 'status_changed' }, 'Ada marked it as Done'],
    [{ type: 'made_urgent' }, 'Ada made it urgent'],
    [{ type: 'triage_new' }, 'New issue in ENG triage from Ada'],
    [{ type: 'triage_outcome', entries: [entry] }, 'Ada marked your issue as a duplicate'],
  ] as const)('says what happened: %o', (fields, words) => {
    expect(whatHappened({ ...row, ...fields }, issue, 'Ada', 'Done')).toBe(words);
  });

  it('writes compact times', () => {
    expect([ago(0), ago(5), ago(180), ago(2880)].map((at) => shortAgo(at, NOW))).toEqual([
      'now',
      '5m',
      '3h',
      '2d',
    ]);
  });
});
