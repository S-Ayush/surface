// PLAN-042 S3, SPEC-042 AC-7: a triage action undone and done again is not announced twice.
import { describe, expect, it } from 'vitest';
import {
  addEntry,
  recipientsOf,
  type NotificationContent,
  type NotificationEntry,
} from './notification.js';

const entry = (
  type: NotificationEntry['type'],
  outcome: NotificationEntry['outcome'] = null,
): NotificationEntry => ({
  type,
  actorId: 'ada',
  commentId: null,
  statusId: null,
  outcome,
  at: '2026-12-30T10:00:00.000Z',
});

const row = (first: NotificationEntry, readAt: string | null = null): NotificationContent => {
  const made = addEntry(undefined, first);
  if (made === undefined) throw new Error('no row');
  return { ...made, readAt };
};

describe('triage entries', () => {
  it.each([null, '2026-12-30T11:00:00.000Z'])('are not repeated (read at %s)', (readAt) => {
    expect(addEntry(row(entry('triage_new'), readAt), entry('triage_new'))).toBeUndefined();
    const accepted = entry('triage_outcome', 'accepted');
    expect(addEntry(row(accepted, readAt), accepted)).toBeUndefined();
  });

  it('are added when the outcome changes, and changes back', () => {
    const declined = addEntry(
      row(entry('triage_outcome', 'accepted')),
      entry('triage_outcome', 'declined'),
    );
    expect(declined?.eventCount).toBe(2);
    expect(addEntry(declined, entry('triage_outcome', 'accepted'))?.eventCount).toBe(3);
  });
});

const later = (of: NotificationEntry, ms: number): NotificationEntry => ({
  ...of,
  at: new Date(Date.parse(of.at) + ms).toISOString(),
});
const DAY = 86_400_000;

describe('a new stay in Triage', () => {
  it.each([null, '2026-12-30T11:00:00.000Z'])('is announced again (read at %s)', (readAt) => {
    const filed = entry('triage_new');
    expect(addEntry(row(filed, readAt), later(filed, DAY))).toBeDefined();
  });

  it('brings a second decline to the creator', () => {
    const declined = entry('triage_outcome', 'declined');
    expect(addEntry(row(declined), later(declined, DAY))?.eventCount).toBe(2);
    expect(addEntry(row(declined), later(declined, 30_000))).toBeUndefined();
  });

  it('is not announced when the issue only returns from an undone action', () => {
    const facts = {
      actorId: 'ada',
      subscribers: [],
      triageMembers: ['leo'],
      categoryOfStatus: () => undefined,
    };
    const back = (data: object) => recipientsOf({ type: 'issue.updated', data }, facts).get('leo');
    expect(back({ triage: true })).toEqual(['triage_new']);
    expect(back({ triage: true, returned: true })).toBeUndefined();
  });
});
