// SPEC-032 AC-2, E-1, E-6: generated cycles are consecutive, non-overlapping and start at local
// midnight, for any settings and time zone, DST included.
import fc from 'fast-check';
import { propertyParameters } from '@surface/config/properties';
import { describe, expect, it } from 'vitest';
import {
  firstCycleBounds,
  nextCycleBounds,
  startOfLocalDay,
  type CycleCalendarSettings,
} from './cycle-calendar.js';

const ZONES = [
  'UTC',
  'Europe/Berlin',
  'Europe/London',
  'America/New_York',
  'America/Los_Angeles',
  'America/Santiago',
  'America/Havana',
  'America/Sao_Paulo',
  'Asia/Kolkata',
  'Asia/Kathmandu',
  'Asia/Tokyo',
  'Asia/Beirut',
  'Australia/Sydney',
  'Australia/Lord_Howe',
  'Pacific/Auckland',
  'Pacific/Chatham',
  'Pacific/Kiritimati',
  'Pacific/Pago_Pago',
];

const settings: fc.Arbitrary<CycleCalendarSettings> = fc.record({
  durationWeeks: fc.integer({ min: 1, max: 8 }),
  cooldownWeeks: fc.integer({ min: 0, max: 2 }),
  startWeekday: fc.integer({ min: 0, max: 6 }),
});

const instant = fc.date({
  min: new Date('2015-01-01T00:00:00Z'),
  max: new Date('2035-12-31T00:00:00Z'),
  noInvalidDate: true,
});

const local = (at: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);

/** `at` is the first instant of its local date: the minute before it is on an earlier date. */
function expectLocalDayStart(at: Date, timeZone: string): void {
  expect(local(new Date(at.getTime() - 60_000), timeZone) < local(at, timeZone)).toBe(true);
  expect(startOfLocalDay(at, timeZone)).toEqual(at);
}

const weekday = (at: Date, timeZone: string) =>
  new Date(`${local(at, timeZone)}T00:00:00Z`).getUTCDay();
const days = (from: Date, to: Date, timeZone: string) =>
  (Date.parse(`${local(to, timeZone)}T00:00:00Z`) -
    Date.parse(`${local(from, timeZone)}T00:00:00Z`)) /
  86_400_000;

describe('cycle bounds', () => {
  const two = { durationWeeks: 2, cooldownWeeks: 0, startWeekday: 1 };

  it('start the first cycle on the latest start weekday, so it contains now', () => {
    expect(firstCycleBounds(two, new Date('2026-12-16T09:00:00Z'), 'UTC')).toEqual({
      startsAt: new Date('2026-12-14T00:00:00Z'),
      endsAt: new Date('2026-12-28T00:00:00Z'),
    });
  });

  it('stay at local midnight across the start of summer time', () => {
    expect(firstCycleBounds(two, new Date('2026-03-25T09:00:00Z'), 'Europe/Berlin')).toEqual({
      startsAt: new Date('2026-03-22T23:00:00Z'),
      endsAt: new Date('2026-04-05T22:00:00Z'),
    });
  });

  it('use the first instant of a date that has no midnight', () => {
    // Santiago springs forward at 00:00 on Sunday 6 September 2026: that date starts at 01:00.
    const bounds = firstCycleBounds(
      { ...two, startWeekday: 0 },
      new Date('2026-09-08T12:00:00Z'),
      'America/Santiago',
    );
    expect(bounds.startsAt).toEqual(new Date('2026-09-06T04:00:00Z'));
  });

  it('leave the cooldown between two cycles', () => {
    const next = nextCycleBounds(
      { ...two, cooldownWeeks: 1 },
      new Date('2026-12-28T00:00:00Z'),
      'UTC',
    );
    expect(next.startsAt).toEqual(new Date('2027-01-04T00:00:00Z'));
  });

  it('never start before the previous end after a time zone change', () => {
    const previousEnd = new Date('2026-12-28T00:00:00Z');
    const next = nextCycleBounds(two, previousEnd, 'America/New_York');
    expect(next.startsAt).toEqual(new Date('2026-12-28T05:00:00Z'));
  });
});

describe('cycle bounds (properties)', () => {
  it('are consecutive, non-overlapping and start at local midnight on the start weekday', () => {
    fc.assert(
      fc.property(settings, instant, fc.constantFrom(...ZONES), (s, now, zone) => {
        let bounds = firstCycleBounds(s, now, zone);
        expect(bounds.startsAt.getTime()).toBeLessThanOrEqual(now.getTime());
        for (let i = 0; i < 6; i++) {
          expectLocalDayStart(bounds.startsAt, zone);
          expectLocalDayStart(bounds.endsAt, zone);
          expect(weekday(bounds.startsAt, zone)).toBe(s.startWeekday);
          expect(days(bounds.startsAt, bounds.endsAt, zone)).toBe(s.durationWeeks * 7);
          const next = nextCycleBounds(s, bounds.endsAt, zone);
          expect(days(bounds.endsAt, next.startsAt, zone)).toBe(s.cooldownWeeks * 7);
          bounds = next;
        }
      }),
      propertyParameters({ seed: 32_002, numRuns: 300 }),
    );
  });

  it('never overlap the previous cycle, whatever its end, the new settings or the new zone', () => {
    fc.assert(
      fc.property(settings, instant, fc.constantFrom(...ZONES), (s, previousEnd, zone) => {
        const next = nextCycleBounds(s, previousEnd, zone);
        expect(next.startsAt.getTime()).toBeGreaterThanOrEqual(previousEnd.getTime());
        expect(next.endsAt.getTime()).toBeGreaterThan(next.startsAt.getTime());
        expectLocalDayStart(next.startsAt, zone);
        expect(weekday(next.startsAt, zone)).toBe(s.startWeekday);
      }),
      propertyParameters({ seed: 32_006, numRuns: 300 }),
    );
  });
});
