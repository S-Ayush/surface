// PLAN-034 S3, SPEC-034 AC-3: the projects page's controls and the filter a saved view stores
// round-trip, and a filter they can't say is left to the view.
import {
  FilterSchema,
  PROJECT_FILTER_FIELDS,
  matches,
  resolveFilter,
  type Filter,
} from '@surface/domain';
import { describe, expect, it } from 'vitest';
import {
  MATCH_ALL,
  NO_CONDITIONS,
  both,
  fromFilter,
  toFilter,
  type Conditions,
} from '../src/features/planning/project-conditions.js';

const FULL: Conditions = {
  statuses: ['planned', 'in_progress'],
  lead: '0192f0c1-7e5a-7b3c-9d4e-0000000000a1',
  team: '0192f0c1-7e5a-7b3c-9d4e-0000000000b1',
  priority: '2',
};

describe('toFilter and fromFilter', () => {
  it('make nothing of no conditions, and one condition alone', () => {
    expect(toFilter(NO_CONDITIONS)).toBeNull();
    expect(toFilter({ ...NO_CONDITIONS, priority: '1' })).toEqual({
      field: 'priority',
      op: 'eq',
      value: 1,
    });
  });

  it('round-trip every combination of the controls', () => {
    for (const bits of Array.from({ length: 16 }, (_, n) => n)) {
      const c: Conditions = {
        statuses: bits & 1 ? FULL.statuses : [],
        lead: bits & 2 ? FULL.lead : '',
        team: bits & 4 ? FULL.team : '',
        priority: bits & 8 ? FULL.priority : '',
      };
      expect(fromFilter(toFilter(c))).toEqual(c);
    }
  });

  it('read "everything" as no conditions', () => {
    expect(fromFilter(MATCH_ALL)).toEqual(NO_CONDITIONS);
    expect(fromFilter(null)).toEqual(NO_CONDITIONS);
  });

  it('leave a filter the controls can’t say to the view', () => {
    const lead = { field: 'lead', op: 'eq', value: FULL.lead } as Filter;
    expect(fromFilter({ or: [lead, lead] })).toBeUndefined();
    expect(fromFilter({ and: [lead, lead] })).toBeUndefined();
    expect(fromFilter({ field: 'creator', op: 'eq', value: FULL.lead })).toBeUndefined();
    expect(fromFilter({ field: 'team', op: 'in', value: [FULL.team, FULL.team] })).toBeUndefined();
    expect(fromFilter({ field: 'targetDate', op: 'lt', value: '2026-12-31' })).toBeUndefined();
  });
});

describe('what a saved view stores', () => {
  it('is a valid filter, and "everything" matches every project', () => {
    expect(FilterSchema.safeParse(MATCH_ALL).success).toBe(true);
    expect(FilterSchema.safeParse(toFilter(FULL)).success).toBe(true);
    const resolved = resolveFilter(MATCH_ALL, PROJECT_FILTER_FIELDS, {
      now: 0,
      timeZone: 'UTC',
      me: null,
    });
    expect(matches(resolved, {}, () => undefined)).toBe(true);
  });

  it('can be narrowed by the controls', () => {
    const a = { field: 'creator', op: 'eq', value: FULL.lead } as Filter;
    const b = toFilter({ ...NO_CONDITIONS, priority: '1' });
    expect(both(a, null)).toBe(a);
    expect(both(null, b)).toBe(b);
    expect(both(a, b)).toEqual({ and: [a, b] });
  });
});
