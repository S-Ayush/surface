// PLAN-021 S2, SPEC-021 AC-28 (`sidebarTeams`): every team once, skipped ids, the rest by name.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { sidebarTeams } from './sidebar-teams.js';
import { uid } from './view-scope-world.js';

const teamList = fc
  .uniqueArray(fc.integer({ min: 1, max: 12 }), { maxLength: 8 })
  .chain((ns) =>
    fc.tuple(...ns.map((n) => fc.string({ maxLength: 4 }).map((name) => ({ id: uid(n), name })))),
  );
const orderOf = fc.array(
  fc.oneof(fc.integer({ min: 1, max: 16 }).map(uid), fc.constant(null), fc.constant(7)),
  { maxLength: 14 },
);

describe('sidebarTeams (properties)', () => {
  it('lists every team exactly once, whatever the saved order holds', () => {
    fc.assert(
      fc.property(teamList, orderOf, (teams, order) => {
        const result = sidebarTeams(teams, order);
        expect(result.map((t) => t.id).sort()).toEqual(teams.map((t) => t.id).sort());
      }),
      propertyParameters({ seed: 21_201, numRuns: 400 }),
    );
  });

  it('puts the ordered teams first, in order, skipping ids that are not teams', () => {
    fc.assert(
      fc.property(teamList, orderOf, (teams, order) => {
        const result = sidebarTeams(teams, order).map((t) => t.id);
        const have = new Set(teams.map((t) => t.id));
        const expected = [
          ...new Set(order.filter((x): x is string => typeof x === 'string' && have.has(x))),
        ];
        expect(result.slice(0, expected.length)).toEqual(expected);
      }),
      propertyParameters({ seed: 21_202, numRuns: 400 }),
    );
  });

  it('orders the unordered teams by name, and an uppercase id counts as the same team', () => {
    fc.assert(
      fc.property(teamList, (teams) => {
        const rest = sidebarTeams(teams, undefined).map((t) => t.name.toLowerCase());
        expect(rest).toEqual([...rest].sort());
        expect(
          sidebarTeams(
            teams,
            teams.map((t) => t.id.toUpperCase()),
          ),
        ).toEqual(
          sidebarTeams(
            teams,
            teams.map((t) => t.id),
          ),
        );
      }),
      propertyParameters({ seed: 21_203, numRuns: 300 }),
    );
  });

  it('treats a saved order that is not a list as no order', () => {
    const teams = [
      { id: uid(2), name: 'b' },
      { id: uid(1), name: 'a' },
    ];
    for (const bad of [null, undefined, 'x', { 0: uid(2) }, 5]) {
      expect(sidebarTeams(teams, bad).map((t) => t.name)).toEqual(['a', 'b']);
    }
  });
});
