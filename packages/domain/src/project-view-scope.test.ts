// PLAN-034 S3, SPEC-034 AC-4 and E-5: a project view's scope check answers like an issue view's.
// A value the actor can't see and an unknown one look the same; a shared view can't name a private
// team its scope can't see; a personal view can.
import { describe, expect, it } from 'vitest';
import type { Filter } from './filter/index.js';
import {
  dropUnresolvableProjectFilter,
  projectViewScopeProblems,
  projectViewScopeReferences,
} from './project-view-scope.js';
import { DES, ENG, indexedLookups, scanLookups, UNKNOWN, USERS, uid } from './view-scope-world.js';
import { VIEW_SCOPE_UNKNOWN_MESSAGE, type ViewScope } from './view-scope.js';

const WORKSPACE: ViewScope = { kind: 'workspace' };
const PERSONAL: ViewScope = { kind: 'personal' };
const cond = (field: string, value: unknown, op = 'in'): Filter => ({ field, op, value }) as Filter;
const IN_DES = [DES.id];
const IN_NONE: string[] = [];

describe('references of a project filter', () => {
  it('collects team, lead, member and creator ids with their paths, skipping "me" and other fields', () => {
    const filter: Filter = {
      and: [
        cond('team', [ENG.id]),
        { or: [cond('lead', USERS[0], 'eq'), cond('member', ['me', USERS[1]])] },
        cond('status', ['started']),
        cond('creator', USERS[0], 'eq'),
      ],
    };
    expect(projectViewScopeReferences(filter)).toEqual([
      { kind: 'team', id: ENG.id, path: 'filters.and[0].value[0]' },
      { kind: 'user', id: USERS[0], path: 'filters.and[1].or[0].value' },
      { kind: 'user', id: USERS[1], path: 'filters.and[1].or[1].value[1]' },
      { kind: 'user', id: USERS[0], path: 'filters.and[3].value' },
    ]);
  });

  it('has none for no filter', () => {
    expect(projectViewScopeReferences(null)).toEqual([]);
  });
});

describe('the scope check (AC-4)', () => {
  it('answers NOT_FOUND alike for a team the actor can’t see and for one that doesn’t exist', () => {
    const lookups = scanLookups(IN_NONE);
    const hidden = projectViewScopeProblems(cond('team', [DES.id]), WORKSPACE, lookups);
    const missing = projectViewScopeProblems(cond('team', [UNKNOWN.team]), WORKSPACE, lookups);
    expect(hidden).toEqual([
      { code: 'NOT_FOUND', message: VIEW_SCOPE_UNKNOWN_MESSAGE, path: 'filters.value[0]' },
    ]);
    expect(missing).toEqual(hidden);
  });

  it('refuses a private team in a workspace view even when the actor is in it, naming the team', () => {
    const problems = projectViewScopeProblems(
      cond('team', [DES.id]),
      WORKSPACE,
      scanLookups(IN_DES),
    );
    expect(problems).toEqual([
      {
        code: 'INVALID_INPUT',
        message:
          "A workspace view can't name DES, a private team. Make it a DES view or a personal view instead.",
        path: 'filters.value[0]',
      },
    ]);
  });

  it('lets a view of that team, and a personal view, name it', () => {
    const lookups = scanLookups(IN_DES);
    expect(
      projectViewScopeProblems(cond('team', [DES.id]), { kind: 'team', teamId: DES.id }, lookups),
    ).toEqual([]);
    expect(projectViewScopeProblems(cond('team', [DES.id]), PERSONAL, lookups)).toEqual([]);
  });

  it('refuses a user nobody can see, and accepts one that exists', () => {
    const lookups = scanLookups(IN_NONE);
    expect(
      projectViewScopeProblems(cond('lead', UNKNOWN.user, 'eq'), WORKSPACE, lookups),
    ).toHaveLength(1);
    expect(projectViewScopeProblems(cond('lead', USERS[0], 'eq'), WORKSPACE, lookups)).toEqual([]);
  });

  it('is the same for both kinds of lookups', () => {
    const filter: Filter = {
      and: [cond('team', [DES.id, ENG.id]), cond('member', [UNKNOWN.user])],
    };
    for (const memberOf of [IN_NONE, IN_DES]) {
      for (const scope of [WORKSPACE, PERSONAL]) {
        expect(projectViewScopeProblems(filter, scope, indexedLookups(memberOf))).toEqual(
          projectViewScopeProblems(filter, scope, scanLookups(memberOf)),
        );
      }
    }
  });
});

describe('scope cleanup (E-5)', () => {
  it('drops a team that no longer resolves, at every depth, and lists a condition left empty', () => {
    const filter: Filter = {
      and: [
        cond('team', [DES.id]),
        { or: [cond('team', [DES.id, ENG.id]), cond('lead', uid(77), 'eq')] },
      ],
    };
    const cleaned = dropUnresolvableProjectFilter(filter, scanLookups(IN_NONE));
    expect(cleaned.filters).toEqual({
      and: [cond('team', []), { or: [cond('team', [ENG.id]), cond('lead', uid(77), 'eq')] }],
    });
    expect(cleaned.removed).toBe(2);
    expect(cleaned.emptyConditions).toEqual(['filters.and[0]', 'filters.and[1].or[1]']);
    expect(filter).toEqual({
      and: [
        cond('team', [DES.id]),
        { or: [cond('team', [DES.id, ENG.id]), cond('lead', uid(77), 'eq')] },
      ],
    });
  });

  it('changes nothing when everything resolves, and a second run changes nothing more', () => {
    const filter = cond('team', [ENG.id]);
    const once = dropUnresolvableProjectFilter(filter, scanLookups(IN_NONE));
    expect(once).toEqual({ filters: filter, removed: 0, emptyConditions: [] });
    const dirty = dropUnresolvableProjectFilter(cond('team', [DES.id]), scanLookups(IN_NONE));
    expect(dropUnresolvableProjectFilter(dirty.filters, scanLookups(IN_NONE)).removed).toBe(0);
  });
});
