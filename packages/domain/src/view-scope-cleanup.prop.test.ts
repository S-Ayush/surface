// PLAN-021 S2, SPEC-021 §4.4 item 4 and 6 (AC-9, AC-25): after `dropUnresolvable`, item 1 finds no
// NOT_FOUND anywhere in `display`, whatever it holds (label groups in both groupings, every other
// grouping, ids in upper and lower case), and none in `filters` except at a condition item 6 leaves
// for the user to fix. The result is a valid view state, the input is untouched, a second clean-up
// changes nothing, and the number of removed values equals the model's. A label group that can't
// resolve is reset by SPEC-020 §4.1 (E12): Status for the grouping, then Status for the
// sub-grouping unless that makes them equal (then none). Every case runs: the server relies on it.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { dropUnresolvable, viewScopeProblems } from './view-scope.js';
import {
  build,
  modelGroupingGone,
  modelRemoved,
  specArb,
  type PrivateTeam,
} from './view-scope-gen.js';
import { DES, HR, scanLookups } from './view-scope-world.js';
import { readViewState, ViewStateSchema } from './view-state.js';

const MEMBERS: PrivateTeam[][] = [[], ['DES'], ['HR'], ['DES', 'HR']];
const idsOf = (member: readonly PrivateTeam[]): string[] =>
  member.map((team) => (team === 'DES' ? DES.id : HR.id));

describe('dropUnresolvable (properties)', () => {
  it('leaves nothing for item 1 to refuse, except what the user must fix', () => {
    fc.assert(
      fc.property(specArb('any'), (spec) => {
        const { filter, display } = build(spec, false);
        fc.pre(ViewStateSchema.safeParse(display).success);
        const before = JSON.stringify([filter, display]);
        for (const member of MEMBERS) {
          const lookups = scanLookups(idsOf(member));
          const result = dropUnresolvable(filter, display, lookups);
          expect(JSON.stringify([filter, display])).toBe(before);
          expect(ViewStateSchema.safeParse(result.display).success).toBe(true);
          const problems = viewScopeProblems(
            result.filters,
            result.display,
            { kind: 'personal' },
            lookups,
          );
          const notFound = problems.filter((p) => p.code === 'NOT_FOUND');
          expect(notFound.filter((p) => p.path.startsWith('display'))).toEqual([]);
          // A condition left with one value that can't resolve is listed for the user to fix.
          const allowed = new Set(result.emptyConditions.map((path) => `${path}.value`));
          expect(notFound.every((p) => allowed.has(p.path))).toBe(true);
        }
      }),
      propertyParameters({ seed: 21_121, numRuns: 600 }, { full: true }),
    );
  });

  it('removes as many values as the model says, and resets groupings by the spec', () => {
    fc.assert(
      fc.property(specArb('any'), (spec) => {
        const { filter, display } = build(spec, false);
        fc.pre(ViewStateSchema.safeParse(display).success);
        for (const member of MEMBERS) {
          const result = dropUnresolvable(filter, display, scanLookups(idsOf(member)));
          expect(result.removed).toBe(modelRemoved(spec, member));
          // A grouping the build already turned to none (equal to the other) names nothing.
          const resetGrouping =
            typeof display.grouping !== 'string' && modelGroupingGone(spec.grouping, member);
          const resetSub =
            typeof display.subGrouping !== 'string' && modelGroupingGone(spec.subGrouping, member);
          expect(result.resetGroupings.includes('grouping')).toBe(resetGrouping);
          expect(result.resetGroupings.includes('subGrouping')).toBe(resetSub);
          // Status for each missing group; `readViewState` then applies the "equal reads as none" rule.
          const expected = readViewState({
            ...display,
            grouping: resetGrouping ? 'status' : display.grouping,
            subGrouping: resetSub ? 'status' : display.subGrouping,
          });
          expect(result.display?.grouping).toEqual(expected.grouping);
          expect(result.display?.subGrouping).toEqual(expected.subGrouping);
        }
      }),
      propertyParameters({ seed: 21_122, numRuns: 500 }, { full: true }),
    );
  });

  it('is idempotent: cleaning twice removes and resets nothing more', () => {
    fc.assert(
      fc.property(specArb('any'), (spec) => {
        const { filter, display } = build(spec, false);
        fc.pre(ViewStateSchema.safeParse(display).success);
        for (const member of MEMBERS) {
          const lookups = scanLookups(idsOf(member));
          const once = dropUnresolvable(filter, display, lookups);
          const twice = dropUnresolvable(once.filters, once.display, lookups);
          expect(twice.removed).toBe(0);
          expect(twice.resetGroupings).toEqual([]);
          expect(twice.filters).toEqual(once.filters);
          expect(twice.display).toEqual(once.display);
        }
      }),
      propertyParameters({ seed: 21_123, numRuns: 400 }, { full: true }),
    );
  });

  it('changes nothing for a valid spec', () => {
    fc.assert(
      fc.property(specArb('valid'), (spec) => {
        const { filter, display } = build(spec, false);
        fc.pre(ViewStateSchema.safeParse(display).success);
        for (const member of MEMBERS) {
          const result = dropUnresolvable(filter, display, scanLookups(idsOf(member)));
          expect(result.filters).toEqual(filter);
          expect(result.display).toEqual(display);
          expect(result.removed).toBe(0);
          expect(result.note).toBeUndefined();
          expect(result.resetGroupings).toEqual([]);
        }
      }),
      propertyParameters({ seed: 21_124, numRuns: 300 }, { full: true }),
    );
  });
});
