// PLAN-021 S2, SPEC-021 AC-9 (property part): a generated filter and display, with ids and names
// from {public, private-only (DES or HR), held by two private teams, both, unknown, containing
// `:`, in two categories} in lower and upper case, plus `me`, values that are no uuid, `exists`,
// nested groups, label groups in both groupings and every hiddenColumns grouping. Checks:
// - the client's lookups (arrays) and the server's (maps) give one answer (the same function, so
//   this finds only a lookup difference);
// - the answer equals `modelProblems`, a model that reads the spec and the actor's teams and never
//   calls the code under test, for the workspace, personal, a public team and each private team;
// - modes: `valid` specs pass everywhere, and a `oneHidden` spec has exactly one hidden value;
// - what the actor can't see is answered exactly like an unknown value and never named.
// Leak properties run every case: `{ full: true }`.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { viewScopeProblems, type ViewScope } from './view-scope.js';
import {
  build,
  modelProblems,
  scopeTeamId,
  specArb,
  type Hide,
  type PrivateTeam,
  type ScopeName,
  type ViewSpec,
} from './view-scope-gen.js';
import { DES, HR, indexedLookups, scanLookups } from './view-scope-world.js';

const SCOPES: ScopeName[] = ['workspace', 'personal', 'ENG', 'DES', 'HR'];
const MEMBERS: PrivateTeam[][] = [[], ['DES'], ['HR'], ['DES', 'HR']];
const idsOf = (member: readonly PrivateTeam[]): string[] =>
  member.map((team) => (team === 'DES' ? DES.id : HR.id));

function scopeOf(name: ScopeName): ViewScope {
  if (name === 'workspace') return { kind: 'workspace' };
  if (name === 'personal') return { kind: 'personal' };
  return { kind: 'team', teamId: scopeTeamId(name) };
}

/** Runs the function and the model for one actor and scope and compares them. */
function expectModel(spec: ViewSpec, member: PrivateTeam[], name: ScopeName): void {
  const { filter, display } = build(spec, false);
  const problems = viewScopeProblems(filter, display, scopeOf(name), scanLookups(idsOf(member)));
  const expected = modelProblems(spec, member, name);
  expect(problems.map((p) => p.code).sort()).toEqual(expected.map((e) => e.code).sort());
  const named = problems
    .filter((p) => p.code === 'INVALID_INPUT')
    .map((p) => /can't name (\w+),/.exec(p.message)?.[1] ?? '?')
    .sort();
  expect(named).toEqual(
    expected
      .filter((e) => e.code === 'INVALID_INPUT')
      .map((e) => e.team ?? '?')
      .sort(),
  );
  const prefix = name === 'workspace' ? 'A workspace view' : 'A team view';
  for (const p of problems) {
    if (p.code === 'INVALID_INPUT') expect(p.message.startsWith(prefix)).toBe(true);
  }
}

describe('viewScopeProblems (properties)', () => {
  it('gives the same answer from the client and the server lookups', () => {
    fc.assert(
      fc.property(specArb('any'), (spec) => {
        const { filter, display } = build(spec, false);
        for (const member of MEMBERS) {
          for (const name of SCOPES) {
            expect(
              viewScopeProblems(filter, display, scopeOf(name), scanLookups(idsOf(member))),
            ).toEqual(
              viewScopeProblems(filter, display, scopeOf(name), indexedLookups(idsOf(member))),
            );
          }
        }
      }),
      propertyParameters({ seed: 21_101, numRuns: 400 }, { full: true }),
    );
  });

  it('matches the model for every actor and scope, with the right code and team named', () => {
    fc.assert(
      fc.property(specArb('any'), (spec) => {
        for (const member of MEMBERS) for (const name of SCOPES) expectModel(spec, member, name);
      }),
      propertyParameters({ seed: 21_102, numRuns: 500 }, { full: true }),
    );
  });

  it('accepts a valid spec for every actor and scope', () => {
    fc.assert(
      fc.property(specArb('valid'), (spec) => {
        const { filter, display } = build(spec, false);
        for (const member of MEMBERS) {
          for (const name of SCOPES) {
            expect(
              viewScopeProblems(filter, display, scopeOf(name), scanLookups(idsOf(member))),
            ).toEqual([]);
          }
        }
      }),
      propertyParameters({ seed: 21_104, numRuns: 400 }, { full: true }),
    );
  });

  it('with exactly one private value: one problem, INVALID_INPUT for a member, NOT_FOUND for others', () => {
    fc.assert(
      fc.property(specArb('oneHidden'), (spec) => {
        // Exactly one hidden value, by the model: an actor in neither team gets one NOT_FOUND.
        fc.pre(modelProblems(spec, [], 'workspace').length === 1);
        const { filter, display } = build(spec, false);
        const outsider = viewScopeProblems(filter, display, scopeOf('workspace'), scanLookups([]));
        expect(outsider.map((p) => p.code)).toEqual(['NOT_FOUND']);
        const member = viewScopeProblems(
          filter,
          display,
          scopeOf('workspace'),
          scanLookups(idsOf(['DES'])),
        );
        expect(member.map((p) => p.code)).toEqual(['INVALID_INPUT']);
        // The same path, with no value in it.
        expect(member[0]?.path).toBe(outsider[0]?.path);
        for (const name of SCOPES) for (const m of MEMBERS) expectModel(spec, m, name);
      }),
      propertyParameters({ seed: 21_105, numRuns: 400 }, { full: true }),
    );
  });

  it('answers what the actor cannot see exactly like an unknown value, and never names it', () => {
    // An actor in neither team, one only in HR, one only in DES: each hides the other team's rows.
    const actors: { member: PrivateTeam[]; hide: Hide; hiddenTeams: PrivateTeam[] }[] = [
      { member: [], hide: true, hiddenTeams: ['DES', 'HR'] },
      { member: ['HR'], hide: ['DES'], hiddenTeams: ['DES'] },
      { member: ['DES'], hide: ['HR'], hiddenTeams: ['HR'] },
    ];
    fc.assert(
      fc.property(specArb('any'), (spec) => {
        const hidden = build(spec, false);
        for (const { member, hide, hiddenTeams } of actors) {
          const unknown = build(spec, hide);
          const lookups = scanLookups(idsOf(member));
          for (const name of SCOPES) {
            const a = viewScopeProblems(hidden.filter, hidden.display, scopeOf(name), lookups);
            const b = viewScopeProblems(unknown.filter, unknown.display, scopeOf(name), lookups);
            expect(a).toEqual(b);
            const text = JSON.stringify(a);
            for (const team of hiddenTeams) expect(text).not.toContain(team);
            if (hiddenTeams.includes('DES')) expect(text).not.toContain('Only DES');
          }
        }
      }),
      propertyParameters({ seed: 21_103, numRuns: 500 }, { full: true }),
    );
  });
});
