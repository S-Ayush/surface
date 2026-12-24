// SPEC-020 §3.10, SPEC-021 §4.4 (M3): a hidden Project or Cycle column is a reference like any
// other. A project or cycle of a team the actor can't see is NOT_FOUND, never FORBIDDEN, and a
// shared view can't name one that only some of its viewers see.
import { describe, expect, it } from 'vitest';
import { viewScopeProblems, viewScopeReferences } from './view-scope.js';
import {
  CYCLES,
  DES,
  ENG,
  indexedLookups,
  PROJECTS,
  scanLookups,
  UNKNOWN,
} from './view-scope-world.js';
import { DEFAULT_VIEW_STATE, type ViewState } from './view-state.js';
import { idKey } from './view-state-keys.js';

const hiding = (grouping: 'project' | 'cycle', keys: string[]): ViewState => ({
  ...DEFAULT_VIEW_STATE,
  grouping,
  hiddenColumns: { [grouping]: keys },
});

const project = (teamId: string): string => {
  const found = PROJECTS.find((p) => p.teamId === teamId);
  if (found === undefined) throw new Error(`no project for ${teamId}`);
  return found.id;
};
const cycle = (teamId: string): string => {
  const found = CYCLES.find((c) => c.teamId === teamId);
  if (found === undefined) throw new Error(`no cycle for ${teamId}`);
  return found.id;
};

describe('hidden Project and Cycle columns in the scope check', () => {
  it('reads an id key under project or cycle as a reference of that kind', () => {
    const refs = viewScopeReferences(null, hiding('project', [idKey(project(ENG.id))]));
    expect(refs).toMatchObject([{ kind: 'project', id: project(ENG.id) }]);
    const cycleRefs = viewScopeReferences(null, hiding('cycle', [idKey(cycle(ENG.id))]));
    expect(cycleRefs).toMatchObject([{ kind: 'cycle', id: cycle(ENG.id) }]);
  });

  it('accepts a project and a cycle of a public team in a workspace view', () => {
    const lookups = scanLookups([]);
    const display = hiding('project', [idKey(project(ENG.id))]);
    expect(viewScopeProblems(null, display, { kind: 'workspace' }, lookups)).toEqual([]);
    const cycles = hiding('cycle', [idKey(cycle(ENG.id))]);
    expect(viewScopeProblems(null, cycles, { kind: 'workspace' }, lookups)).toEqual([]);
  });

  it("answers NOT_FOUND for a private team's project or cycle the actor can't see", () => {
    for (const lookups of [scanLookups([]), indexedLookups([])]) {
      const asProject = viewScopeProblems(
        null,
        hiding('project', [idKey(project(DES.id))]),
        { kind: 'personal' },
        lookups,
      );
      expect(asProject.map((p) => p.code)).toEqual(['NOT_FOUND']);
      const asCycle = viewScopeProblems(
        null,
        hiding('cycle', [idKey(cycle(DES.id))]),
        { kind: 'personal' },
        lookups,
      );
      expect(asCycle.map((p) => p.code)).toEqual(['NOT_FOUND']);
    }
  });

  it('answers a missing id exactly like an invisible one', () => {
    const lookups = scanLookups([]);
    const hidden = viewScopeProblems(
      null,
      hiding('project', [idKey(project(DES.id))]),
      { kind: 'personal' },
      lookups,
    );
    const missing = viewScopeProblems(
      null,
      hiding('project', [idKey(UNKNOWN.project)]),
      { kind: 'personal' },
      lookups,
    );
    expect(hidden.map(({ code, message }) => ({ code, message }))).toEqual(
      missing.map(({ code, message }) => ({ code, message })),
    );
  });

  it("lets a member save a private team's column in their own view, but not in a workspace view", () => {
    const lookups = scanLookups([DES.id]);
    const display = hiding('cycle', [idKey(cycle(DES.id))]);
    expect(viewScopeProblems(null, display, { kind: 'personal' }, lookups)).toEqual([]);
    expect(viewScopeProblems(null, display, { kind: 'workspace' }, lookups)).not.toEqual([]);
    expect(viewScopeProblems(null, display, { kind: 'team', teamId: DES.id }, lookups)).toEqual([]);
  });

  it('is answered the same by the client scan and the server index', () => {
    for (const memberOf of [[], [DES.id], [DES.id, ENG.id]]) {
      for (const id of [...PROJECTS.map((p) => p.id), UNKNOWN.project]) {
        const display = hiding('project', [idKey(id)]);
        for (const scope of [{ kind: 'personal' }, { kind: 'workspace' }] as const) {
          expect(viewScopeProblems(null, display, scope, scanLookups(memberOf))).toEqual(
            viewScopeProblems(null, display, scope, indexedLookups(memberOf)),
          );
        }
      }
    }
  });
});
