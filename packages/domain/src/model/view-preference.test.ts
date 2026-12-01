// PLAN-021 S5 (SPEC-021 §4.3, AC-31, AC-19): the `ViewPreference` model, the key columns, the
// 500 cap's choice of rows, and the placeholder id. NOT RUN (M2 test pause).
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  MY_ISSUES_TABS,
  placeholderPreferenceId,
  preferenceColumns,
  preferencesToEvict,
  VIEW_PREFERENCE_LIMIT,
  ViewPreference,
  type PreferenceAge,
  type PreferenceKey,
} from './view-preference.js';
import { PRODUCTION_MODELS } from './workspace-models.js';

const T = '0192f0c1-7e5a-7b3c-9d4e-000000000001';
const V = '0192f0c1-7e5a-7b3c-9d4e-000000000002';
const L = '0192f0c1-7e5a-7b3c-9d4e-000000000003';
const ME = '0192f0c1-7e5a-7b3c-9d4e-0000000000aa';

describe('the ViewPreference model', () => {
  it('is a production model, so client and server hash it alike (AC-19)', () => {
    expect(PRODUCTION_MODELS).toContain(ViewPreference);
  });

  it('declares no groups and no refs: it is user-scoped, in its owner’s user group only', () => {
    expect(Object.keys(ViewPreference.fields)).not.toContain('groups');
    expect(ViewPreference.refs).toEqual({});
  });

  it('names SPEC-023’s My issues tabs', () => {
    expect([...MY_ISSUES_TABS]).toEqual(['assigned', 'created']);
  });
});

describe('preferenceColumns', () => {
  it('sets the columns of the target and nulls the rest', () => {
    expect(preferenceColumns({ target: 'team', teamId: T, tab: 'all' })).toEqual({
      target: 'team',
      teamId: T,
      viewId: null,
      labelId: null,
      tab: 'all',
    });
    expect(preferenceColumns({ target: 'view', viewId: V })).toEqual({
      target: 'view',
      teamId: null,
      viewId: V,
      labelId: null,
      tab: null,
    });
    expect(preferenceColumns({ target: 'myIssues', tab: 'created' })).toEqual({
      target: 'myIssues',
      teamId: null,
      viewId: null,
      labelId: null,
      tab: 'created',
    });
    expect(preferenceColumns({ target: 'label', labelId: L })).toEqual({
      target: 'label',
      teamId: null,
      viewId: null,
      labelId: L,
      tab: null,
    });
  });
});

const row = (id: number, minute: number, second = 0): PreferenceAge => ({
  id: `0192f0c1-7e5a-7b3c-9d4e-${String(id).padStart(12, '0')}`,
  updatedAt: new Date(Date.UTC(2026, 10, 30, 10, minute, second)).toISOString(),
});

describe('preferencesToEvict (AC-31, E47)', () => {
  it('pushes nothing out while the user has room', () => {
    const others = Array.from({ length: VIEW_PREFERENCE_LIMIT - 1 }, (_, i) => row(i + 1, 1));
    expect(preferencesToEvict(others)).toEqual([]);
  });

  it('drops the least recently updated when the new one is the 501st', () => {
    const others = Array.from({ length: VIEW_PREFERENCE_LIMIT }, (_, i) =>
      row(i + 1, 10 + (i % 40)),
    );
    const oldest = others.filter((r) => r.updatedAt === row(0, 10).updatedAt);
    const [gone] = preferencesToEvict(others);
    expect(preferencesToEvict(others)).toHaveLength(1);
    expect(oldest.map((r) => r.id)).toContain(gone);
  });

  it('breaks a tie of equal times by the lowest id', () => {
    const others = [row(5, 10), row(2, 10), row(9, 10), row(1, 11)];
    expect(preferencesToEvict(others, 4)).toEqual([row(2, 10).id]);
  });

  it('compares times as times, so `Z` and `+00:00` spellings of one instant tie', () => {
    const z = { id: 'b', updatedAt: '2026-11-30T10:00:00.000Z' };
    const offset = { id: 'a', updatedAt: '2026-11-30T10:00:00.000+00:00' };
    const later = { id: 'c', updatedAt: '2026-11-30T10:00:00.001Z' };
    expect(preferencesToEvict([z, offset, later], 3)).toEqual(['a']);
  });

  it('drops several when the user is already over the limit', () => {
    const others = [row(1, 1), row(2, 2), row(3, 3), row(4, 4)];
    expect(preferencesToEvict(others, 2)).toEqual([row(1, 1).id, row(2, 2).id, row(3, 3).id]);
  });

  // The expected answer is computed another way: take the minimum by a plain scan, one at a time.
  it('picks the same rows as removing the minimum one by one (property)', () => {
    const rowArb = fc.record({
      id: fc.integer({ min: 1, max: 60 }),
      second: fc.integer({ min: 0, max: 4 }),
    });
    fc.assert(
      fc.property(
        fc.uniqueArray(rowArb, { selector: (r) => r.id, maxLength: 40 }),
        fc.integer({ min: 1, max: 41 }),
        (generated, limit) => {
          const others = generated.map((r) => row(r.id, 0, r.second));
          const pool = [...others];
          const expected: string[] = [];
          for (let excess = pool.length + 1 - limit; excess > 0; excess--) {
            let min = 0;
            for (let i = 1; i < pool.length; i++) {
              const a = pool[i];
              const b = pool[min];
              if (a === undefined || b === undefined) continue;
              const earlier =
                Date.parse(a.updatedAt) < Date.parse(b.updatedAt) ||
                (a.updatedAt === b.updatedAt && a.id < b.id);
              if (earlier) min = i;
            }
            const [taken] = pool.splice(min, 1);
            if (taken !== undefined) expected.push(taken.id);
          }
          expect(preferencesToEvict(others, limit)).toEqual(expected);
        },
      ),
      propertyParameters({ seed: 2105001, numRuns: 300 }),
    );
  });
});

describe('placeholderPreferenceId', () => {
  const keys: PreferenceKey[] = [
    { target: 'team', teamId: T, tab: 'all' },
    { target: 'team', teamId: T, tab: 'active' },
    { target: 'view', viewId: V },
    { target: 'myIssues', tab: 'assigned' },
    { target: 'myIssues', tab: 'created' },
    { target: 'label', labelId: L },
  ];
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/;

  it('is the same for the same user and key, and a UUIDv7 in shape', () => {
    for (const key of keys) {
      const id = placeholderPreferenceId(ME, key);
      expect(id).toBe(placeholderPreferenceId(ME, key));
      expect(id).toMatch(UUID);
    }
  });

  it('differs per key and per user', () => {
    const ids = keys.map((key) => placeholderPreferenceId(ME, key));
    expect(new Set(ids).size).toBe(keys.length);
    expect(placeholderPreferenceId(T, { target: 'view', viewId: V })).not.toBe(
      placeholderPreferenceId(ME, { target: 'view', viewId: V }),
    );
  });
});
