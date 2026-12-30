import { describe, expect, it } from 'vitest';
import { dayLabel, priorityName } from './format.js';

describe('project values as people read them', () => {
  it('shows a date of this year without the year', () => {
    expect(dayLabel('2027-02-15', '2027-01-01')).toBe('Feb 15');
  });
  it('adds the year for another year', () => {
    expect(dayLabel('2027-02-15', '2026-12-30')).toBe('Feb 15, 2027');
  });
  it('names a priority', () => {
    expect(priorityName(2)).toBe('High');
    expect(priorityName(0)).toBe('No priority');
  });
});
