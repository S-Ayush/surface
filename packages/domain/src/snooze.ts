/**
 * Snoozing (SPEC-040 §4.5; PLAN-040 S1). Nothing runs when the time comes: the state is derived
 * from the clock, on the server and the client alike.
 */
export interface SnoozeTimes {
  readonly readAt: string | null;
  readonly snoozedUntil: string | null;
  readonly lastEventAt: string;
}

export type NotificationState = 'snoozed' | 'unread' | 'read';

const time = (iso: string): number => Date.parse(iso);

export function notificationState(row: SnoozeTimes, now: Date): NotificationState {
  if (row.snoozedUntil !== null && time(row.snoozedUntil) > now.getTime()) return 'snoozed';
  return row.readAt === null ? 'unread' : 'read';
}

/** When a row sorts: the end of a past snooze, else its last event. */
export function effectiveAt(row: SnoozeTimes, now: Date): string {
  return row.snoozedUntil !== null && time(row.snoozedUntil) <= now.getTime()
    ? row.snoozedUntil
    : row.lastEventAt;
}

/** Newest `effectiveAt` first, then `id`. */
export function compareNotifications(
  a: SnoozeTimes & { readonly id: string },
  b: SnoozeTimes & { readonly id: string },
  now: Date,
): number {
  return time(effectiveAt(b, now)) - time(effectiveAt(a, now)) || (a.id < b.id ? -1 : 1);
}

export const SNOOZE_MESSAGES = {
  past: 'Pick a time in the future.',
  tooFar: 'Pick a time within a year.',
} as const;

/** Why `until` can't be snoozed to, or undefined. */
export function snoozeProblem(until: string, now: Date): string | undefined {
  if (!(time(until) > now.getTime())) return SNOOZE_MESSAGES.past;
  const limit = new Date(now);
  limit.setUTCFullYear(limit.getUTCFullYear() + 1);
  return time(until) > limit.getTime() ? SNOOZE_MESSAGES.tooFar : undefined;
}

export const SNOOZE_CHOICES = ['hour', 'tomorrow', 'nextWeek', 'month'] as const;
export type SnoozeChoice = (typeof SNOOZE_CHOICES)[number];

/** The time a choice names, in the zone of the runtime (the user's, in the browser). */
export function snoozeUntil(choice: SnoozeChoice, now: Date): Date {
  if (choice === 'hour') return new Date(now.getTime() + 3_600_000);
  const at = new Date(now);
  at.setHours(9, 0, 0, 0);
  if (choice === 'tomorrow') at.setDate(at.getDate() + 1);
  // The next Monday, a week ahead when today is one.
  else if (choice === 'nextWeek') at.setDate(at.getDate() + ((8 - at.getDay()) % 7 || 7));
  else {
    // The same day next month, or that month's last day.
    const day = at.getDate();
    at.setDate(1);
    at.setMonth(at.getMonth() + 1);
    const last = new Date(at.getFullYear(), at.getMonth() + 1, 0).getDate();
    at.setDate(Math.min(day, last));
  }
  return at;
}
