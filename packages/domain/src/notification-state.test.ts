// SPEC-040 AC-6, AC-15 (§4.5, §5.2; PLAN-040 S1): snoozing and pruning are choices over the
// clock; no job runs when a snooze ends.
import { describe, expect, it } from 'vitest';
import { notificationsToPrune } from './notification.js';
import {
  compareNotifications,
  effectiveAt,
  notificationState,
  snoozeProblem,
  snoozeUntil,
} from './snooze.js';

const NOW = new Date('2026-12-30T12:00:00.000Z');
const PAST = '2026-12-30T11:00:00.000Z';
const FUTURE = '2026-12-30T13:00:00.000Z';
const row = (id: string, over: object = {}) => ({
  id,
  readAt: null as string | null,
  snoozedUntil: null as string | null,
  lastEventAt: '2026-12-29T00:00:00.000Z',
  ...over,
});

describe('snooze', () => {
  it('hides a row until its time, then returns it unread at the top', () => {
    const snoozed = row('a', { snoozedUntil: FUTURE });
    expect(notificationState(snoozed, NOW)).toBe('snoozed');
    expect(notificationState(snoozed, new Date(FUTURE))).toBe('unread');
    expect(effectiveAt(snoozed, NOW)).toBe(snoozed.lastEventAt);
    expect(effectiveAt(snoozed, new Date(FUTURE))).toBe(FUTURE);
    const newer = row('b', { lastEventAt: PAST });
    expect([newer, snoozed].sort((x, y) => compareNotifications(x, y, new Date(FUTURE)))).toEqual([
      snoozed,
      newer,
    ]);
  });

  it('takes a time in the future and within a year', () => {
    expect(snoozeProblem(FUTURE, NOW)).toBeUndefined();
    expect(snoozeProblem(PAST, NOW)).toBe('Pick a time in the future.');
    expect(snoozeProblem('2027-12-30T12:00:00.000Z', NOW)).toBeUndefined();
    expect(snoozeProblem('2027-12-30T12:00:01.000Z', NOW)).toBe('Pick a time within a year.');
  });

  it('names times in the local zone', () => {
    // A Wednesday, late in the day, at the end of a month.
    const now = new Date(2027, 2, 31, 22, 15);
    expect(snoozeUntil('hour', now)).toEqual(new Date(2027, 2, 31, 23, 15));
    expect(snoozeUntil('tomorrow', now)).toEqual(new Date(2027, 3, 1, 9, 0));
    expect(snoozeUntil('nextWeek', now)).toEqual(new Date(2027, 3, 5, 9, 0));
    expect(snoozeUntil('nextWeek', new Date(2027, 3, 5, 8, 0))).toEqual(
      new Date(2027, 3, 12, 9, 0),
    );
    expect(snoozeUntil('month', now)).toEqual(new Date(2027, 3, 30, 9, 0));
  });
});

describe('notificationsToPrune', () => {
  const day = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

  it('removes rows read more than 90 days ago, and keeps unread ones of any age', () => {
    const rows = [
      row('old-read', { readAt: day(91), lastEventAt: day(92) }),
      row('new-read', { readAt: day(1), lastEventAt: day(200) }),
      row('old-unread', { lastEventAt: day(200) }),
    ];
    expect(notificationsToPrune(rows, NOW)).toEqual(['old-read']);
  });

  it('keeps 2,000 rows, dropping the oldest read ones before the oldest unread', () => {
    const rows = Array.from({ length: 2003 }, (_, i) =>
      row(`r${String(i).padStart(4, '0')}`, {
        readAt: i < 2 ? day(1) : null,
        lastEventAt: new Date(NOW.getTime() - (2003 - i) * 1000).toISOString(),
      }),
    );
    expect(notificationsToPrune(rows, NOW).sort()).toEqual(['r0000', 'r0001', 'r0002']);
  });
});
