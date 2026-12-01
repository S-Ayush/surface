// PLAN-021 S4 (SPEC-021 §4.1, §5.1): the groups of `CustomView` and `ViewDefault`.
//
// Mutation to check (nobody has run these tests or shown they fail with it): in
// `customViewGroups`, make the `personal` case return `[WORKSPACE_GROUP]`, or add `workspace` to
// it. The personal-view tests below fail.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { propertyParameters } from '@surface/config/properties';
import {
  CustomView,
  ViewDefault,
  customViewGroups,
  viewDefaultGroups,
  viewTeamGroups,
} from './view-models.js';
import { PRODUCTION_MODELS } from './workspace-models.js';

const OWNER = '0192f0c1-7e5a-7b3c-9d4e-0000000000a1';
const TEAM = '0192f0c1-7e5a-7b3c-9d4e-0000000000b1';
const OTHER_TEAM = '0192f0c1-7e5a-7b3c-9d4e-0000000000b2';
const publicTeam = { id: TEAM, private: false };
const privateTeam = { id: TEAM, private: true };

describe('the view models', () => {
  it('are production models, so client and server hash them alike', () => {
    expect(PRODUCTION_MODELS).toContain(CustomView);
    expect(PRODUCTION_MODELS).toContain(ViewDefault);
  });

  it('carry their groups to the client, as eager rows of a team do', () => {
    expect(Object.keys(CustomView.fields)).toContain('groups');
    expect(Object.keys(ViewDefault.fields)).toContain('groups');
  });
});

describe('customViewGroups', () => {
  it('puts a workspace view in the workspace group', () => {
    expect(customViewGroups({ scope: 'workspace', teamId: null, ownerId: OWNER })).toEqual([
      'workspace',
    ]);
  });

  it('puts a team view in its public team’s group, the workspace', () => {
    expect(customViewGroups({ scope: 'team', teamId: TEAM, ownerId: OWNER }, publicTeam)).toEqual([
      'workspace',
    ]);
  });

  it('puts a team view in its private team’s group only', () => {
    expect(customViewGroups({ scope: 'team', teamId: TEAM, ownerId: OWNER }, privateTeam)).toEqual([
      `team:${TEAM}`,
    ]);
  });

  it('puts a personal view in its owner’s user group and nowhere else', () => {
    expect(customViewGroups({ scope: 'personal', teamId: null, ownerId: OWNER })).toEqual([
      `user:${OWNER}`,
    ]);
  });

  it('shows a row with missing or mismatched data to nobody', () => {
    const bad = [
      [{ scope: 'workspace', teamId: TEAM, ownerId: OWNER }, publicTeam],
      [{ scope: 'team', teamId: null, ownerId: OWNER }, publicTeam],
      [{ scope: 'team', teamId: TEAM, ownerId: OWNER }, undefined],
      [{ scope: 'team', teamId: OTHER_TEAM, ownerId: OWNER }, publicTeam],
      [{ scope: 'personal', teamId: TEAM, ownerId: OWNER }, publicTeam],
      [{ scope: 'personal', teamId: null, ownerId: null }, undefined],
      [{ scope: 'personal', teamId: null }, undefined],
      [{ scope: 'shared', teamId: null, ownerId: OWNER }, undefined],
      [{ teamId: null, ownerId: OWNER }, undefined],
    ] as const;
    for (const [view, team] of bad)
      expect(customViewGroups(view, team), JSON.stringify(view)).toEqual([]);
  });

  // Invariants, not a restatement of the function: whatever the scope, ids and team facts, a row
  // never reaches a group its audience doesn't own.
  it('never leaks, whatever the scope, ids and team (properties)', () => {
    const scopes = fc.constantFrom('workspace', 'team', 'personal', 'other', undefined);
    fc.assert(
      fc.property(
        scopes,
        fc.uuid(),
        fc.option(fc.uuid(), { nil: null }),
        fc.option(fc.uuid(), { nil: null }),
        fc.boolean(),
        fc.boolean(),
        (scope, ownerId, teamId, otherTeamId, isPrivate, matching) => {
          const facts =
            teamId === null
              ? undefined
              : { id: matching ? teamId : (otherTeamId ?? randomId()), private: isPrivate };
          const groups = customViewGroups({ scope, teamId, ownerId }, facts);
          // A private team's rows never reach the workspace.
          if (isPrivate && scope === 'team') expect(groups).not.toContain('workspace');
          // Only a personal view is in a user group, and then only its owner's.
          for (const group of groups.filter((g) => g.startsWith('user:'))) {
            expect(scope).toBe('personal');
            expect(group).toBe(`user:${ownerId}`);
          }
          // A personal view is never in a team group or the workspace.
          if (scope === 'personal') {
            expect(groups.every((g) => g === `user:${ownerId}`)).toBe(true);
          }
          // A team view is in at most one group, and in none when its team isn't the row's team
          // or the row names no team.
          if (scope === 'team') {
            expect(groups.length).toBeLessThanOrEqual(1);
            if (teamId === null || facts === undefined || facts.id !== teamId) {
              expect(groups).toEqual([]);
            } else if (isPrivate) {
              expect(groups).toEqual([`team:${teamId}`]);
            }
          }
          // An unknown or missing scope is shown to nobody.
          if (scope === 'other' || scope === undefined) expect(groups).toEqual([]);
        },
      ),
      propertyParameters({ numRuns: 1000, seed: 21_004_001 }, { full: true }),
    );
  });
});

const randomId = () => '0192f0c1-7e5a-7b3c-9d4e-0000000000ff';

describe('viewDefaultGroups', () => {
  it('gives a team’s default its team’s groups', () => {
    expect(viewDefaultGroups({ teamId: TEAM }, publicTeam)).toEqual(['workspace']);
    expect(viewDefaultGroups({ teamId: TEAM }, privateTeam)).toEqual([`team:${TEAM}`]);
    expect(viewTeamGroups(privateTeam)).toEqual([`team:${TEAM}`]);
  });

  it('shows a default with no team, or another team’s facts, to nobody', () => {
    expect(viewDefaultGroups({ teamId: null }, publicTeam)).toEqual([]);
    expect(viewDefaultGroups({ teamId: TEAM })).toEqual([]);
    expect(viewDefaultGroups({ teamId: OTHER_TEAM }, publicTeam)).toEqual([]);
  });
});
