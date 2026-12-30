// SPEC-040 AC-4, E-6 (§4.4; PLAN-040 S1): any run of events keeps one row whose fields follow the
// newest entry, holds at most 10, and counts every event since it was last read.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  addEntry,
  NOTIFICATION_TYPES,
  type NotificationContent,
  type NotificationEntry,
} from './notification.js';

const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 0, minute)).toISOString();

const entry = (minute: number, overrides: Partial<NotificationEntry> = {}): NotificationEntry => ({
  type: 'commented',
  actorId: 'leo',
  commentId: `c${String(minute)}`,
  statusId: null,
  outcome: null,
  at: at(minute),
  ...overrides,
});

const added = (row: NotificationContent | undefined, next: NotificationEntry) => {
  const result = addEntry(row, next);
  if (result === undefined) throw new Error('the entry changed nothing');
  return result;
};

describe('addEntry', () => {
  it('starts a read row afresh with the new entry alone', () => {
    const read = { ...added(added(undefined, entry(1)), entry(2)), readAt: at(3) };
    const next = added(read, entry(4));
    expect(next.entries).toEqual([entry(4)]);
    expect(next).toMatchObject({ eventCount: 1, readAt: null, lastEventAt: at(4) });
  });

  it('keeps a running snooze and drops an ended one', () => {
    const snoozed = { ...added(undefined, entry(1)), snoozedUntil: at(10) };
    expect(added(snoozed, entry(5)).snoozedUntil).toBe(at(10));
    expect(added(snoozed, entry(11)).snoozedUntil).toBeNull();
  });

  it('ignores the same mention twice while unread', () => {
    const mention = (minute: number) => entry(minute, { type: 'mentioned', commentId: null });
    const row = added(undefined, mention(1));
    expect(addEntry(row, mention(2))).toBeUndefined();
    expect(
      addEntry(row, entry(2, { type: 'mentioned', commentId: null, actorId: 'dana' })),
    ).toBeDefined();
    expect(addEntry({ ...row, readAt: at(3) }, mention(4))).toBeDefined();
  });

  it('keeps the newer headline and time when an older event arrives late', () => {
    const row = added(undefined, entry(5));
    const next = added(row, entry(2, { type: 'mentioned', actorId: 'dana' }));
    expect([next.type, next.actorId, next.lastEventAt]).toEqual([row.type, row.actorId, at(5)]);
    expect(next.entries.map((e) => e.at)).toEqual([at(2), at(5)]);
    expect(next.eventCount).toBe(2);

    const afterRead = added({ ...row, readAt: at(6) }, entry(3));
    expect([afterRead.lastEventAt, afterRead.readAt]).toEqual([at(5), null]);
  });

  it('follows the newest entry over any run of events and reads', () => {
    const step = fc.record({ type: fc.constantFrom(...NOTIFICATION_TYPES), read: fc.boolean() });
    fc.assert(
      fc.property(fc.array(step, { minLength: 1, maxLength: 40 }), (steps) => {
        let row: NotificationContent | undefined;
        let unreadRun = 0;
        steps.forEach(({ type, read }, i) => {
          if (read && row !== undefined) {
            row = { ...row, readAt: at(i) };
            unreadRun = 0;
          }
          // A triage entry the row already holds says nothing new (SPEC-042 §6).
          const triage = type === 'triage_new' || type === 'triage_outcome';
          if (triage && row?.entries.some((old) => old.type === type)) {
            expect(addEntry(row, entry(i, { type }))).toBeUndefined();
            return;
          }
          row = added(row, entry(i, { type }));
          unreadRun += 1;
          expect(row.eventCount).toBe(unreadRun);
          expect(row.entries).toHaveLength(Math.min(unreadRun, 10));
          expect(row.entries.at(-1)).toEqual(entry(i, { type }));
          expect(row).toMatchObject({ type, lastEventAt: at(i), readAt: null });
        });
      }),
      propertyParameters({ seed: 40_001, numRuns: 200 }),
    );
  });
});
