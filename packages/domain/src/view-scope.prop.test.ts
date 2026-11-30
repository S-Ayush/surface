// PLAN-021 S2, SPEC-021 AC-9 (property part): a generated filter and display, with ids and names
// from {public, private-only, both, unknown, containing `:`} in lower and upper case, over every
// id kind, label groups in both groupings and every hiddenColumns grouping. Three checks:
// - the client's lookups (arrays) and the server's (maps) give one answer;
// - the answer equals a simple model that reads the spec, not the function under test;
// - what the actor can't see is answered exactly like an unknown value and never named.
// Leak properties run every case: `{ full: true }`.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { viewScopeProblems, type ViewScope } from './view-scope.js';
import { build, refStates, viewSpec } from './view-scope-gen.js';
import { DES, ENG, indexedLookups, scanLookups } from './view-scope-world.js';

const WORKSPACE: ViewScope = { kind: 'workspace' };
const PERSONAL: ViewScope = { kind: 'personal' };
const scopes: ViewScope[] = [
  WORKSPACE,
  PERSONAL,
  { kind: 'team', teamId: ENG.id },
  { kind: 'team', teamId: DES.id },
];
const actors = [[], [DES.id]];

describe('viewScopeProblems (properties)', () => {
  it('gives the same answer from the client and the server lookups', () => {
    fc.assert(
      fc.property(viewSpec, (spec) => {
        const { filter, display } = build(spec, false);
        for (const member of actors) {
          for (const scope of scopes) {
            expect(viewScopeProblems(filter, display, scope, scanLookups(member))).toEqual(
              viewScopeProblems(filter, display, scope, indexedLookups(member)),
            );
          }
        }
      }),
      propertyParameters({ seed: 21_101, numRuns: 400 }, { full: true }),
    );
  });

  it('passes exactly when the simple model says so, with the right code', () => {
    fc.assert(
      fc.property(viewSpec, (spec) => {
        const { filter, display } = build(spec, false);
        const states = refStates(spec);
        const unknown = states.includes('unknown');
        const hidden = states.includes('private');
        for (const member of actors) {
          const inDes = member.length > 0;
          // The actor outside DES can't see a private value at all: it is unknown to them.
          const unknownToActor = unknown || (hidden && !inDes);
          const workspace = viewScopeProblems(filter, display, WORKSPACE, scanLookups(member));
          const personal = viewScopeProblems(filter, display, PERSONAL, scanLookups(member));
          expect(workspace.length === 0).toBe(!unknown && !hidden);
          expect(personal.length === 0).toBe(!unknownToActor);
          if (unknownToActor) {
            expect(workspace.every((p) => p.code === 'NOT_FOUND')).toBe(true);
            expect(personal.every((p) => p.code === 'NOT_FOUND')).toBe(true);
          } else if (hidden) {
            expect(workspace.every((p) => p.code === 'INVALID_INPUT')).toBe(true);
          }
          // One problem per unresolvable (step 1) or per private value (step 2).
          const wanted = unknownToActor
            ? states.filter((s) => s === 'unknown' || (s === 'private' && !inDes)).length
            : states.filter((s) => s === 'private').length;
          expect(workspace.length).toBe(wanted);
        }
      }),
      propertyParameters({ seed: 21_102, numRuns: 500 }, { full: true }),
    );
  });

  it('answers what the actor cannot see exactly like an unknown value, and never names it', () => {
    fc.assert(
      fc.property(viewSpec, (spec) => {
        const hidden = build(spec, false);
        const unknown = build(spec, true);
        const lookups = scanLookups([]);
        for (const scope of scopes) {
          const a = viewScopeProblems(hidden.filter, hidden.display, scope, lookups);
          const b = viewScopeProblems(unknown.filter, unknown.display, scope, lookups);
          expect(a).toEqual(b);
          const text = JSON.stringify(a);
          expect(text).not.toContain('DES');
          expect(text).not.toContain(DES.id);
          expect(text).not.toContain('only des');
        }
      }),
      propertyParameters({ seed: 21_103, numRuns: 500 }, { full: true }),
    );
  });
});
