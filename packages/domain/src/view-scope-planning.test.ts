// SPEC-020 §3.10, SPEC-021 §4.4 (M3): a hidden Project or Cycle column is a reference like any
// other. A project or cycle of a team the actor can't see is NOT_FOUND, never FORBIDDEN, and a
// shared view can't name one that only some of its viewers see.
import { describe, expect, it } from 'vitest';
import type { Filter } from './filter/index.js';
import { dropUnresolvable, viewScopeProblems, viewScopeReferences } from './view-scope.js';
import {
  CYCLES,
  DES,
  ENG,
  indexedLookups,
  ISSUES,
  MILESTONES,
  PROJECTS,
  scanLookups,
  UNKNOWN,
} from './view-scope-world.js';
import { DEFAULT_VIEW_STATE, type ViewState } from './view-state.js';
import { idKey } from './view-state-keys.js';

const hiding = (grouping: 'project' | 'cycle' | 'parent', keys: string[]): ViewState => ({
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

  it('reads an id key under parent as an issue, and hides nothing of a private team', () => {
    const eng = ISSUES.find((i) => i.teamId === ENG.id)?.id ?? '';
    const des = ISSUES.find((i) => i.teamId === DES.id)?.id ?? '';
    expect(viewScopeReferences(null, hiding('parent', [idKey(eng)]))).toMatchObject([
      { kind: 'issue', id: eng },
    ]);
    const seen = viewScopeProblems(
      null,
      hiding('parent', [idKey(des)]),
      { kind: 'personal' },
      scanLookups([]),
    );
    const missing = viewScopeProblems(
      null,
      hiding('parent', [idKey(UNKNOWN.issue)]),
      { kind: 'personal' },
      scanLookups([]),
    );
    expect(seen.map((p) => p.code)).toEqual(['NOT_FOUND']);
    expect(seen).toEqual(missing);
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

// SPEC-021 §4.4 item 2: the same rules for the `project`, `cycle`, `milestone` and `parent` values
// of a filter.
const FIELDS = ['project', 'cycle', 'milestone', 'parent'] as const;
const rowsOf = (field: (typeof FIELDS)[number]) =>
  field === 'project'
    ? PROJECTS
    : field === 'cycle'
      ? CYCLES
      : field === 'milestone'
        ? MILESTONES
        : ISSUES;
const KIND_OF = {
  project: 'project',
  cycle: 'cycle',
  milestone: 'milestone',
  parent: 'issue',
} as const;
const idsOf = (field: (typeof FIELDS)[number], teamId: string): string => {
  const rows = rowsOf(field);
  const found = rows.find((row) => row.teamId === teamId);
  if (found === undefined) throw new Error(`no ${field} for ${teamId}`);
  return found.id;
};
const named = (field: string, value: string | string[], op = 'in'): Filter =>
  ({ field, op, value }) as Filter;
const unknownOf = (field: (typeof FIELDS)[number]): string => UNKNOWN[KIND_OF[field]];

describe('project, cycle, milestone and parent values of a filter in the scope check', () => {
  it('reads each as a reference of its own kind, with the path of the value', () => {
    for (const field of FIELDS) {
      const id = idsOf(field, ENG.id);
      const filter: Filter = { and: [named(field, [id.toUpperCase()])] };
      expect(viewScopeReferences(filter, null)).toEqual([
        { kind: KIND_OF[field], id, path: 'filters.and[0].value[0]' },
      ]);
    }
  });

  it('accepts a value of a public team in a workspace view', () => {
    for (const field of FIELDS) {
      const filter = named(field, [idsOf(field, ENG.id)]);
      expect(viewScopeProblems(filter, null, { kind: 'workspace' }, scanLookups([]))).toEqual([]);
    }
  });

  it("answers NOT_FOUND for a private team's value the actor can't see, like a missing one", () => {
    for (const field of FIELDS) {
      for (const lookups of [scanLookups([]), indexedLookups([])]) {
        const seen = viewScopeProblems(
          named(field, [idsOf(field, DES.id)]),
          null,
          { kind: 'personal' },
          lookups,
        );
        const missing = viewScopeProblems(
          named(field, [unknownOf(field)]),
          null,
          { kind: 'personal' },
          lookups,
        );
        expect(seen.map((p) => p.code)).toEqual(['NOT_FOUND']);
        expect(seen).toEqual(missing);
      }
    }
  });

  it("refuses a private team's value in a workspace view even for a member, and allows it in a personal one", () => {
    for (const field of FIELDS) {
      const filter = named(field, [idsOf(field, DES.id)]);
      const lookups = scanLookups([DES.id]);
      expect(viewScopeProblems(filter, null, { kind: 'personal' }, lookups)).toEqual([]);
      expect(viewScopeProblems(filter, null, { kind: 'workspace' }, lookups)).toMatchObject([
        { code: 'INVALID_INPUT', path: 'filters.value[0]' },
      ]);
      expect(viewScopeProblems(filter, null, { kind: 'team', teamId: DES.id }, lookups)).toEqual(
        [],
      );
    }
  });

  it('leaves `exists` alone and treats a value that is no id as unknown', () => {
    expect(viewScopeReferences(named('project', true as never, 'exists'), null)).toEqual([]);
    expect(viewScopeReferences(named('cycle', ['yesterday']), null)).toEqual([
      { kind: 'unknown', path: 'filters.value[0]' },
    ]);
  });

  it('names no row for `current`, `next` and `previous` of a cycle (they follow the cycles)', () => {
    expect(viewScopeReferences(named('cycle', ['current', 'next', 'previous']), null)).toEqual([]);
    // Only the cycle field has words: another field's `current` is no id.
    expect(viewScopeReferences(named('project', ['current']), null)).toEqual([
      { kind: 'unknown', path: 'filters.value[0]' },
    ]);
  });

  it('is answered the same by the client scan and the server index', () => {
    for (const memberOf of [[], [DES.id], [DES.id, ENG.id]]) {
      for (const field of FIELDS) {
        const rows = rowsOf(field);
        const ids = [...rows.map((row) => row.id), unknownOf(field)];
        for (const scope of [{ kind: 'personal' }, { kind: 'workspace' }] as const) {
          const filter = named(field, ids);
          expect(viewScopeProblems(filter, null, scope, scanLookups(memberOf))).toEqual(
            viewScopeProblems(filter, null, scope, indexedLookups(memberOf)),
          );
        }
      }
    }
  });

  it("drops a value the actor can't resolve and keeps the rest", () => {
    for (const field of FIELDS) {
      const keep = idsOf(field, ENG.id);
      const filter = named(field, [keep, idsOf(field, DES.id), unknownOf(field)]);
      const dropped = dropUnresolvable(filter, null, scanLookups([]));
      expect(dropped.filters).toEqual(named(field, [keep]));
      expect(dropped.removed).toBe(2);
    }
  });
});
