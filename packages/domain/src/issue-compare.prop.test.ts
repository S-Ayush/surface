// SPEC-020 AC-3: every ordering is a total order (no two distinct issues compare equal,
// antisymmetric, transitive), puts missing values last both ways, Manual ignores `reversed`, and
// Priority equals SPEC-012's `compareIssuesInGroup` then id.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { lookups, user } from '../test/support/display-fixtures.js';
import type { DisplayIssue } from './issue-groups.js';
import { NAME_COLLATOR, compareIssues, compareText } from './issue-compare.js';
import { compareIssuesInGroup } from './issue-order.js';
import { VIEW_ORDERING_FIELDS } from './view-state.js';

const L = {
  statuses: lookups().statuses,
  users: [user('u1', 'Ada'), user('u2', 'ada'), user('u3', 'Bob')],
};

// Few distinct values, so ties are common and the tie-break chain is exercised.
const issues = fc
  .uniqueArray(fc.string({ minLength: 1, maxLength: 4 }), { maxLength: 12 })
  .chain((ids) =>
    fc.tuple(
      ...ids.map((id) =>
        fc.record({
          id: fc.constant(id),
          teamId: fc.constant('t1'),
          title: fc.constantFrom('a', 'A', 'b', 'ä', '\u{1F600}', '�'),
          statusId: fc.constantFrom(...L.statuses.map((s) => s.id), 'gone'),
          priority: fc.integer({ min: 0, max: 4 }),
          assigneeId: fc.constantFrom<string | null>(null, 'u1', 'u2', 'u3', 'gone'),
          labelIds: fc.constant<string[]>([]),
          estimate: fc.option(fc.integer({ min: 0, max: 3 }), { nil: null }),
          dueDate: fc.option(fc.constantFrom('2026-12-01', '2026-12-02'), { nil: null }),
          sortOrder: fc.constantFrom('a0', 'a1', 'a0V'),
          number: fc.option(fc.integer({ min: 1, max: 3 }), { nil: null }),
          createdAt: fc.constantFrom('2026-11-01T00:00:00Z', '2026-11-02T00:00:00Z'),
          updatedAt: fc.constantFrom('2026-11-01T00:00:00Z', '2026-11-02T00:00:00Z'),
          completedAt: fc.constant(null),
          canceledAt: fc.constant(null),
        }),
      ),
    ),
  ) as fc.Arbitrary<DisplayIssue[]>;

const ordering = fc.record({
  field: fc.constantFrom(...VIEW_ORDERING_FIELDS),
  reversed: fc.boolean(),
});

describe('compareIssues (properties)', () => {
  it('is a total order: distinct issues never tie, and it is antisymmetric and transitive', () => {
    fc.assert(
      fc.property(issues, ordering, (list, order) => {
        const compare = compareIssues<DisplayIssue>(order, L);
        for (const a of list) {
          expect(compare(a, a)).toBe(0);
          for (const b of list) {
            if (a !== b) expect(compare(a, b)).not.toBe(0);
            expect(Math.sign(compare(a, b))).toBe(-Math.sign(compare(b, a)) + 0);
            for (const c of list) {
              if (compare(a, b) <= 0 && compare(b, c) <= 0)
                expect(compare(a, c)).toBeLessThanOrEqual(0);
            }
          }
        }
      }),
      propertyParameters({ seed: 20_201, numRuns: 300 }),
    );
  });

  it('gives the same order whatever the input order', () => {
    fc.assert(
      fc.property(issues, ordering, fc.integer(), (list, order, shift) => {
        const compare = compareIssues<DisplayIssue>(order, L);
        const k = list.length === 0 ? 0 : Math.abs(shift) % list.length;
        const rotated = [...list.slice(k), ...list.slice(0, k)].reverse();
        expect([...list].sort(compare).map((i) => i.id)).toEqual(
          rotated.sort(compare).map((i) => i.id),
        );
      }),
      propertyParameters({ seed: 20_202, numRuns: 300 }),
    );
  });

  it('keeps issues with no assignee, due date or estimate after the others, both ways', () => {
    const missing = {
      assignee: (i: DisplayIssue) => i.assigneeId === null || i.assigneeId === 'gone',
      dueDate: (i: DisplayIssue) => i.dueDate === null,
      estimate: (i: DisplayIssue) => i.estimate === null,
      priority: (i: DisplayIssue) => i.priority === 0,
      status: (i: DisplayIssue) => i.statusId === 'gone',
    } as const;
    fc.assert(
      fc.property(
        issues,
        fc.constantFrom(...(Object.keys(missing) as (keyof typeof missing)[])),
        fc.boolean(),
        (list, field, reversed) => {
          const isMissing = missing[field];
          const out = [...list].sort(compareIssues<DisplayIssue>({ field, reversed }, L));
          const firstMissing = out.findIndex(isMissing);
          if (firstMissing >= 0) expect(out.slice(firstMissing).every(isMissing)).toBe(true);
        },
      ),
      propertyParameters({ seed: 20_203, numRuns: 300 }),
    );
  });

  it('ignores reversed for Manual', () => {
    fc.assert(
      fc.property(issues, (list) => {
        const a = [...list].sort(
          compareIssues<DisplayIssue>({ field: 'manual', reversed: false }, L),
        );
        const b = [...list].sort(
          compareIssues<DisplayIssue>({ field: 'manual', reversed: true }, L),
        );
        expect(a.map((i) => i.id)).toEqual(b.map((i) => i.id));
      }),
      propertyParameters({ seed: 20_204, numRuns: 100 }),
    );
  });

  it('orders by Priority exactly as SPEC-012 `compareIssuesInGroup`, then id', () => {
    fc.assert(
      fc.property(issues, (list) => {
        const mine = [...list].sort(
          compareIssues<DisplayIssue>({ field: 'priority', reversed: false }, L),
        );
        const m1 = [...list].sort((a, b) => compareIssuesInGroup(a, b) || compareText(a.id, b.id));
        expect(mine.map((i) => i.id)).toEqual(m1.map((i) => i.id));
      }),
      propertyParameters({ seed: 20_205, numRuns: 300 }),
    );
  });

  it('keeps manual order between issues whose titles or assignee names the collator calls equal', () => {
    fc.assert(
      fc.property(
        issues,
        fc.constantFrom('title', 'assignee'),
        fc.boolean(),
        (list, field, reversed) => {
          const compare = compareIssues<DisplayIssue>({ field, reversed }, L);
          const nameOf = (i: DisplayIssue): string | undefined =>
            field === 'title' ? i.title : L.users.find((u) => u.id === i.assigneeId)?.displayName;
          for (const a of list) {
            for (const b of list) {
              const x = nameOf(a);
              const y = nameOf(b);
              if (a === b || x === undefined || y === undefined) continue;
              if (NAME_COLLATOR.compare(x, y) !== 0) continue;
              const manual = compareText(a.sortOrder, b.sortOrder) || compareText(a.id, b.id);
              expect(Math.sign(compare(a, b))).toBe(Math.sign(manual));
            }
          }
        },
      ),
      propertyParameters({ seed: 20_206, numRuns: 300 }),
    );
  });
});
