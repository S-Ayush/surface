// SPEC-032 §7: the cycle pages' days left, calendar dates and burn-up geometry.
import { describe, expect, it } from 'vitest';
import {
  addCalendarDays,
  burnUp,
  completedPercent,
  dateInZone,
  timeLeft,
  type Totals,
} from '../src/features/planning/cycle-model.js';

const amount = (count: number, points = 0) => ({ count, points });
const totals = (scope: number, completed: number, points = 0): Totals => ({
  scope: amount(scope, points),
  started: amount(0),
  completed: amount(completed),
});
const box = { left: 0, right: 100, top: 0, bottom: 100 };
const range = { startsAt: '2026-12-01T00:00:00.000Z', endsAt: '2026-12-11T00:00:00.000Z' };

describe('cycle numbers', () => {
  it('says how long until a cycle starts or ends', () => {
    const at = (day: string) => Date.parse(`2026-12-${day}T00:00:00.000Z`);
    expect(timeLeft(range.startsAt, range.endsAt, at('01') - 1)).toBe('Starts in 1 day');
    expect(timeLeft(range.startsAt, range.endsAt, at('08'))).toBe('3 days left');
    expect(timeLeft(range.startsAt, range.endsAt, at('11'))).toBe('Ended');
  });

  it('reads a calendar date in the team’s zone and steps over month ends', () => {
    expect(dateInZone('2026-12-31T23:00:00.000Z', 'Asia/Kolkata')).toBe('2027-01-01');
    expect(addCalendarDays('2027-01-01', -1)).toBe('2026-12-31');
  });

  it('counts issues where nothing is estimated', () => {
    expect(completedPercent(totals(4, 1))).toBe(25);
    expect(completedPercent(totals(0, 0))).toBe(0);
  });

  it('places the series on the cycle’s own time axis, with today inside it only', () => {
    const series = [
      { at: range.startsAt, totals: totals(4, 0) },
      { at: '2026-12-06T00:00:00.000Z', totals: totals(4, 2) },
    ];
    const chart = burnUp(series, box, Date.parse('2026-12-06T00:00:00.000Z'), range);
    expect(chart).toMatchObject({ unit: 'count', max: 4, today: 50 });
    expect(chart?.lines.completed).toBe('0.0,100.0 50.0,50.0');
    expect(burnUp(series, box, Date.parse('2027-01-01'), range)?.today).toBeUndefined();
    expect(burnUp([], box, 0)).toBeUndefined();
  });
});
