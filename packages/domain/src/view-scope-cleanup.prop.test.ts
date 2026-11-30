// PLAN-021 S2, SPEC-021 §4.4 item 4 and 6 (AC-9, AC-25): after `dropUnresolvable`, item 1 finds no
// NOT_FOUND anywhere in `display`, whatever it holds (label groups in both groupings, every other
// grouping, ids in upper and lower case), and none in `filters` except at a condition item 6 leaves
// for the user to fix. The result is a valid view state, the input is untouched, and a second
// clean-up removes nothing. Every case runs: the server relies on this for its own answer.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { dropUnresolvable, viewScopeProblems } from './view-scope.js';
import { build, viewSpec } from './view-scope-gen.js';
import { DES, scanLookups } from './view-scope-world.js';
import { ViewStateSchema } from './view-state.js';

const actors = [[], [DES.id]];

describe('dropUnresolvable (properties)', () => {
  it('leaves nothing for item 1 to refuse, except what the user must fix', () => {
    fc.assert(
      fc.property(viewSpec, (spec) => {
        const { filter, display } = build(spec, false);
        fc.pre(ViewStateSchema.safeParse(display).success);
        const before = JSON.stringify([filter, display]);
        for (const member of actors) {
          const lookups = scanLookups(member);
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

  it('resets a label group the actor cannot resolve, as the model says, and counts nothing for it', () => {
    fc.assert(
      fc.property(viewSpec, (spec) => {
        const { filter, display } = build(spec, false);
        fc.pre(ViewStateSchema.safeParse(display).success);
        for (const member of actors) {
          const inDes = member.length > 0;
          const result = dropUnresolvable(filter, display, scanLookups(member));
          const unresolved = (g: typeof spec.grouping): boolean =>
            'labelGroup' in g &&
            (g.labelGroup.variant === 'unknown' || (g.labelGroup.variant === 'private' && !inDes));
          const resetGrouping = unresolved(spec.grouping);
          // The sub-grouping is judged as built: one equal to the grouping was already none.
          const subWasNone = display.subGrouping === 'none';
          const resetSub = !subWasNone && unresolved(spec.subGrouping);
          expect(result.resetGroupings.includes('grouping')).toBe(resetGrouping);
          expect(result.resetGroupings.includes('subGrouping')).toBe(resetSub);
          if (resetGrouping) expect(result.display?.grouping).toBe('status');
          else expect(result.display?.grouping).toEqual(display.grouping);
          if (resetSub) expect(result.display?.subGrouping).toBe('none');
        }
      }),
      propertyParameters({ seed: 21_122, numRuns: 500 }, { full: true }),
    );
  });

  it('is idempotent: cleaning twice removes and resets nothing more', () => {
    fc.assert(
      fc.property(viewSpec, (spec) => {
        const { filter, display } = build(spec, false);
        fc.pre(ViewStateSchema.safeParse(display).success);
        for (const member of actors) {
          const lookups = scanLookups(member);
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
});
