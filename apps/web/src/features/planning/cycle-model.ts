// The cycle pages' numbers as data (SPEC-032 §7): days left, calendar dates in the team's zone and
// the burn-up graph's geometry. Pure functions.

const DAY = 86_400_000;

export interface Amount {
  readonly count: number;
  readonly points: number;
}
export interface Totals {
  readonly scope: Amount;
  readonly started: Amount;
  readonly completed: Amount;
}
export interface SeriesPoint {
  readonly at: string;
  readonly totals: Totals;
}

export const LINES = ['scope', 'started', 'completed'] as const;
export type Line = (typeof LINES)[number];
export type Unit = 'points' | 'count';

/** "3 days left", "Starts in 2 days", or "Ended". `endsAt` is exclusive. */
export function timeLeft(startsAt: string, endsAt: string, now: number): string {
  const days = (ms: number) => {
    const n = Math.max(1, Math.ceil(ms / DAY));
    return n === 1 ? '1 day' : `${String(n)} days`;
  };
  const start = Date.parse(startsAt);
  if (now < start) return `Starts in ${days(start - now)}`;
  const end = Date.parse(endsAt);
  return now >= end ? 'Ended' : `${days(end - now)} left`;
}

/** The calendar date (`YYYY-MM-DD`) of an instant in a time zone. */
export function dateInZone(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(iso));
}

export function addCalendarDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
}

/** Percent of the scope completed: by points, or by issues where nothing is estimated. */
export function completedPercent(totals: Totals): number {
  const unit = totals.scope.points > 0 ? 'points' : 'count';
  const scope = totals.scope[unit];
  return scope === 0 ? 0 : Math.round((totals.completed[unit] / scope) * 100);
}

/** A round axis maximum with an even half: 1, 2, 4, 6, 10, 20, 40… */
function axisMax(value: number): number {
  for (let scale = 1; ; scale *= 10) {
    for (const step of [2, 4, 6, 10]) if (step * scale >= value) return step * scale;
  }
}

export interface Box {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

export interface Chart {
  readonly unit: Unit;
  readonly max: number;
  readonly lines: Readonly<Record<Line, string>>;
  readonly start: number;
  readonly end: number;
  /** The x of today, when it is inside the graph. */
  readonly today: number | undefined;
}

/**
 * The burn-up graph in `box`'s coordinates. The time axis is the cycle's own dates when `range` is
 * given, else the first to the last point of the series.
 */
export function burnUp(
  series: readonly SeriesPoint[],
  box: Box,
  now: number,
  range?: { readonly startsAt: string; readonly endsAt: string },
): Chart | undefined {
  const first = series[0];
  const last = series.at(-1);
  if (first === undefined || last === undefined) return undefined;
  const start = Date.parse(range?.startsAt ?? first.at);
  const end = Math.max(start + DAY, Date.parse(range?.endsAt ?? last.at));
  const unit: Unit = series.some((p) => p.totals.scope.points > 0) ? 'points' : 'count';
  const max = axisMax(Math.max(1, ...series.map((p) => p.totals.scope[unit])));
  const x = (ms: number) =>
    box.left +
    (Math.min(end, Math.max(start, ms)) - start) * ((box.right - box.left) / (end - start));
  const y = (value: number) => box.bottom - (value / max) * (box.bottom - box.top);
  const line = (pick: Line) =>
    series
      .map((p) => `${x(Date.parse(p.at)).toFixed(1)},${y(p.totals[pick][unit]).toFixed(1)}`)
      .join(' ');
  return {
    unit,
    max,
    start,
    end,
    lines: { scope: line('scope'), started: line('started'), completed: line('completed') },
    today: now >= start && now <= end ? x(now) : undefined,
  };
}

export interface DayRow {
  /** `YYYY-MM-DD`, or null for the totals the cycle began with. */
  readonly day: string | null;
  readonly totals: Totals;
}

/**
 * The series as one row a day in `timeZone`. A point holds the totals at its instant: the one at a
 * midnight is what the day before ended with (12 hours back stays right across a clock change),
 * and the last one is the day it falls on, or the cycle's last day once it has closed.
 */
export function dayRows(series: readonly SeriesPoint[], timeZone: string): DayRow[] {
  const rows = new Map<string | null, Totals>();
  series.forEach((point, index) => {
    const back = index === series.length - 1 ? 1 : DAY / 2;
    const day =
      index === 0
        ? null
        : dateInZone(new Date(Date.parse(point.at) - back).toISOString(), timeZone);
    rows.set(day, point.totals);
  });
  return [...rows].map(([day, totals]) => ({ day, totals }));
}
