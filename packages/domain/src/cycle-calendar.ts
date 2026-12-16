/**
 * Cycle boundaries (SPEC-032 §4.2): 00:00 in the team's time zone, computed on calendar dates and
 * then converted to an instant, never by adding 24-hour multiples, so a DST change doesn't shift a
 * cycle by an hour. Where 00:00 doesn't exist, the first instant of that date is used. Pure: the
 * time zone data is the runtime's `Intl`.
 */

export interface CycleCalendarSettings {
  /** 1–8. */
  readonly durationWeeks: number;
  /** 0–2: whole weeks between one cycle's end and the next one's start. */
  readonly cooldownWeeks: number;
  /** 0 Sunday … 6 Saturday, as `teams.cycle_start_weekday`. */
  readonly startWeekday: number;
}

export interface CycleBounds {
  /** Inclusive. */
  readonly startsAt: Date;
  /** Exclusive: the cycle has ended once `endsAt <= now`. */
  readonly endsAt: Date;
}

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/** The wall clock of `at` in `timeZone`, as the epoch milliseconds of the same clock in UTC. */
function wallClock(at: number, timeZone: string): number {
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, number>> = {};
  for (const part of formatterFor(timeZone).formatToParts(at)) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value);
  }
  const { year = 0, month = 1, day = 1, hour = 0, minute = 0, second = 0 } = parts;
  return Date.UTC(year, month - 1, day, hour % 24, minute, second);
}

/**
 * A calendar date as a day number (days since 1970-01-01), so date arithmetic is integer
 * arithmetic with no zone in it.
 */
type DayNumber = number;

function localDay(at: number, timeZone: string): DayNumber {
  return Math.floor(wallClock(at, timeZone) / DAY_MS);
}

function weekdayOf(day: DayNumber): number {
  // 1970-01-01 was a Thursday.
  return (((day + 4) % 7) + 7) % 7;
}

function startOfDay(day: DayNumber, timeZone: string): number {
  const midnight = day * DAY_MS;
  // The offsets a day before and a day after bracket any transition near this midnight.
  const candidates = [midnight - DAY_MS, midnight + DAY_MS]
    .map((probe) => midnight - (wallClock(probe, timeZone) - probe))
    .filter((at) => wallClock(at, timeZone) === midnight)
    .sort((a, b) => a - b);
  const [earliest] = candidates;
  if (earliest !== undefined) return earliest;
  // 00:00 doesn't exist on this date: find the first minute whose local date has arrived.
  let before = midnight - 2 * DAY_MS;
  let after = midnight + 2 * DAY_MS;
  while (after - before > MINUTE_MS) {
    const middle = Math.floor((before + after) / 2 / MINUTE_MS) * MINUTE_MS;
    if (localDay(middle, timeZone) >= day) after = middle;
    else before = middle;
  }
  return after;
}

/** The first instant of the local date that contains `at` in `timeZone`. */
export function startOfLocalDay(at: Date, timeZone: string): Date {
  return new Date(startOfDay(localDay(at.getTime(), timeZone), timeZone));
}

function boundsFrom(
  startDay: DayNumber,
  settings: CycleCalendarSettings,
  timeZone: string,
): CycleBounds {
  return {
    startsAt: new Date(startOfDay(startDay, timeZone)),
    endsAt: new Date(startOfDay(startDay + settings.durationWeeks * 7, timeZone)),
  };
}

/**
 * The bounds of a team's first cycle when cycles are turned on at `now` (AC-1): it starts on the
 * latest start weekday on or before today's local date, so it contains `now`.
 */
export function firstCycleBounds(
  settings: CycleCalendarSettings,
  now: Date,
  timeZone: string,
): CycleBounds {
  const today = localDay(now.getTime(), timeZone);
  const back = (weekdayOf(today) - settings.startWeekday + 7) % 7;
  return boundsFrom(today - back, settings, timeZone);
}

/**
 * The bounds of the cycle after one that ends at `previousEnd` (SPEC-032 §4.2): the first start
 * weekday whose local midnight is not before `previousEnd` plus the cooldown. With no cooldown
 * and unchanged settings it starts exactly at `previousEnd`. A `previousEnd` that isn't a local
 * midnight (the team's zone changed since, E-6) moves to the next one, so cycles never overlap.
 */
export function nextCycleBounds(
  settings: CycleCalendarSettings,
  previousEnd: Date,
  timeZone: string,
): CycleBounds {
  const end = previousEnd.getTime();
  let day = localDay(end, timeZone);
  if (startOfDay(day, timeZone) < end) day += 1;
  day += settings.cooldownWeeks * 7;
  day += (settings.startWeekday - weekdayOf(day) + 7) % 7;
  return boundsFrom(day, settings, timeZone);
}
