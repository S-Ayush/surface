// SPEC-021 AC-40 (resolver) and E52: resolveRelativeValues agrees with filterIssues (PLAN-021 S1).
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { categoryOf, filterArb, ME, NOW, rowArb } from '../../test/support/filter-arbitraries.js';
import { filterIssues, resolveRelativeValues, type Filter, type IssueFilterRow } from '../index.js';

const ZONES = ['UTC', 'Etc/GMT+8', 'Pacific/Kiritimati', 'America/New_York', 'Asia/Kolkata'];
const ctxArb = fc.record({
  now: fc.integer({ min: NOW - 3 * 86_400_000, max: NOW + 3 * 86_400_000 }),
  timeZone: fc.constantFrom(...ZONES),
  me: fc.constant(ME),
});

describe('resolveRelativeValues (properties)', () => {
  it('matches the same rows as evaluating the relative tree with the snapshot as the context', () => {
    fc.assert(
      fc.property(
        filterArb(),
        fc.array(rowArb, { maxLength: 10 }),
        ctxArb,
        ctxArb,
        (filter, rows, ctx, snapshot) => {
          const resolved = resolveRelativeValues(filter, snapshot);
          expect(filterIssues(rows, resolved, ctx, categoryOf)).toEqual(
            filterIssues(
              rows,
              filter,
              { ...ctx, now: snapshot.now, timeZone: snapshot.timeZone },
              categoryOf,
            ),
          );
        },
      ),
      propertyParameters({ seed: 21031, numRuns: 500 }),
    );
  });

  it('leaves no relative value in the day and instant fields, and leaves me alone', () => {
    const relative = /^[+-]?P/;
    const walk = (f: Filter): void => {
      if ('and' in f) f.and.forEach(walk);
      else if ('or' in f) f.or.forEach(walk);
      else if (typeof f.value === 'string') expect(f.value).not.toMatch(relative);
    };
    fc.assert(
      fc.property(filterArb(), ctxArb, (filter, snapshot) => {
        const resolved = resolveRelativeValues(filter, snapshot);
        walk(resolved);
        expect(JSON.stringify(resolved).includes('"me"')).toBe(
          JSON.stringify(filter).includes('"me"'),
        );
      }),
      propertyParameters({ seed: 21032, numRuns: 300 }),
    );
  });
});

describe('resolveRelativeValues around midnight (E52)', () => {
  const row = (dueDate: string): IssueFilterRow => ({
    teamId: null,
    number: 1,
    title: 't',
    statusId: null,
    priority: 0,
    assigneeId: null,
    creatorId: null,
    labelIds: [],
    estimate: null,
    dueDate,
    createdAt: null,
    updatedAt: null,
    startedAt: null,
    canceledAt: null,
    completedAt: null,
    archivedAt: null,
  });
  const today: Filter = { field: 'dueDate', op: 'eq', value: 'P0D' };

  // 07:50Z is 23:50 the day before at UTC-8, 08:10Z is 00:10; 09:50Z is 23:50 at UTC+14, 10:10Z
  // is 00:10 the next day.
  it.each([
    { zone: 'Etc/GMT+8', at: '2026-11-06T07:50:00Z', day: '2026-11-05' },
    { zone: 'Etc/GMT+8', at: '2026-11-06T08:10:00Z', day: '2026-11-06' },
    { zone: 'Pacific/Kiritimati', at: '2026-11-06T09:50:00Z', day: '2026-11-06' },
    { zone: 'Pacific/Kiritimati', at: '2026-11-06T10:10:00Z', day: '2026-11-07' },
    { zone: 'Pacific/Kiritimati', at: '2026-11-05T09:50:00Z', day: '2026-11-05' },
    { zone: 'Pacific/Kiritimati', at: '2026-11-05T10:10:00Z', day: '2026-11-06' },
  ])('resolves P0D to $day at $at in $zone', ({ zone, at, day }) => {
    const snapshot = { now: Date.parse(at), timeZone: zone };
    expect(resolveRelativeValues(today, snapshot)).toEqual({
      field: 'dueDate',
      op: 'eq',
      value: day,
    });
    const rows = [row('2026-11-05'), row('2026-11-06'), row('2026-11-07')];
    const ctx = { now: 0, timeZone: 'UTC', me: ME };
    const matched = filterIssues(rows, resolveRelativeValues(today, snapshot), ctx, categoryOf);
    expect(matched.map((r) => r.dueDate)).toEqual([day]);
  });

  it('writes instants in UTC and keeps absolute days and exists as they are', () => {
    const snapshot = { now: Date.parse('2026-11-06T03:30:00Z'), timeZone: 'Asia/Kolkata' };
    expect(
      resolveRelativeValues(
        {
          and: [
            { field: 'createdAt', op: 'gt', value: '-P1D' },
            { field: 'updatedAt', op: 'lt', value: '2026-11-06T09:00:00+05:30' },
            { field: 'dueDate', op: 'gt', value: '2026-01-01' },
            { field: 'startedAt', op: 'exists', value: false },
            { field: 'assignee', op: 'eq', value: 'me' },
          ],
        },
        snapshot,
      ),
    ).toEqual({
      and: [
        { field: 'createdAt', op: 'gt', value: '2026-11-05T03:30:00.000Z' },
        { field: 'updatedAt', op: 'lt', value: '2026-11-06T03:30:00.000Z' },
        { field: 'dueDate', op: 'gt', value: '2026-01-01' },
        { field: 'startedAt', op: 'exists', value: false },
        { field: 'assignee', op: 'eq', value: 'me' },
      ],
    });
  });
});
