// SPEC-033 AC-4, AC-5, §5: INV-16 and the two visibility kinds hold after any sequence of team
// operations, and visibility never narrows.
import fc from 'fast-check';
import { propertyParameters } from '@surface/config/properties';
import { describe, expect, it } from 'vitest';
import {
  addProjectTeam,
  isValidProjectTeams,
  issueJoinsProject,
  milestoneNameSchema,
  projectDatesProblem,
  projectKind,
  projectMemberId,
  projectNameSchema,
  projectProgress,
  projectStatusTimestamps,
  projectSyncGroups,
  projectTeamId,
  projectTeamSyncGroups,
  removeProjectTeam,
  type ProjectTeamFacts,
  type ProjectTeamsState,
} from './project.js';

const pub = (id: string): ProjectTeamFacts => ({ id, private: false });
const priv = (id: string): ProjectTeamFacts => ({ id, private: true });
const state = (leadTeamId: string, ...teams: ProjectTeamFacts[]): ProjectTeamsState => ({
  leadTeamId,
  teams,
});
const yes = { confirmPublic: true };
const no = { confirmPublic: false };

describe('project kinds', () => {
  it.each([
    ['one public team', [pub('a')], 'public'],
    ['a public and a private team', [pub('a'), priv('p')], 'public'],
    ['one private team', [priv('p')], 'private'],
    ['two private teams', [priv('p'), priv('q')], undefined],
    ['no team', [], undefined],
  ])('%s is %s', (_case, teams, kind) => {
    expect(projectKind(teams)).toBe(kind);
  });

  it('need the lead team to take part, and to be public in a public project', () => {
    expect(isValidProjectTeams('a', [pub('a'), priv('p')])).toBe(true);
    expect(isValidProjectTeams('p', [pub('a'), priv('p')])).toBe(false);
    expect(isValidProjectTeams('z', [pub('a')])).toBe(false);
    expect(isValidProjectTeams('p', [priv('p')])).toBe(true);
  });

  it('give rows their groups', () => {
    expect(projectSyncGroups(pub('a'))).toEqual(['workspace']);
    expect(projectSyncGroups(priv('p'))).toEqual(['team:p']);
    expect(projectTeamSyncGroups(pub('a'))).toEqual(['workspace']);
    expect(projectTeamSyncGroups(priv('p'))).toEqual(['team:p']);
  });

  it('derive one id per project and team, and another per project and user', () => {
    const p = '0190f0c0-0000-7000-8000-000000000001';
    const t = '0190f0c0-0000-7000-8000-000000000002';
    expect(projectTeamId(p.toUpperCase(), t)).toBe(projectTeamId(p, t.toUpperCase()));
    expect(projectTeamId(p, t)).not.toBe(projectTeamId(t, p));
    expect(projectMemberId(p, t)).not.toBe(projectTeamId(p, t));
  });
});

describe('project transitions', () => {
  it('adds any team to a public project', () => {
    expect(addProjectTeam(state('a', pub('a')), priv('p'), no)).toEqual({
      ok: true,
      change: 'add',
      leadTeamId: 'a',
      becomesPublic: false,
    });
  });

  it('makes a private project public only with confirmation, led by the public team', () => {
    const before = state('p', priv('p'));
    expect(addProjectTeam(before, pub('a'), no)).toEqual({ ok: false, reason: 'confirmPublic' });
    expect(addProjectTeam(before, pub('a'), yes)).toEqual({
      ok: true,
      change: 'add',
      leadTeamId: 'a',
      becomesPublic: true,
    });
  });

  it('refuses a second private team in a private project, confirmed or not', () => {
    expect(addProjectTeam(state('p', priv('p')), priv('q'), yes)).toEqual({
      ok: false,
      reason: 'privateProject',
    });
  });

  it('does nothing for a team that already takes part', () => {
    expect(addProjectTeam(state('p', priv('p')), priv('p'), no)).toEqual({
      ok: true,
      change: 'none',
    });
  });

  it('lets an issue bring its team into a public project only', () => {
    expect(issueJoinsProject(state('a', pub('a')), priv('p'))).toEqual({ ok: true, addTeam: true });
    expect(issueJoinsProject(state('p', priv('p')), priv('p'))).toEqual({
      ok: true,
      addTeam: false,
    });
    expect(issueJoinsProject(state('p', priv('p')), pub('a'))).toEqual({
      ok: false,
      reason: 'privateProject',
    });
  });

  it('refuses to remove a team with issues, the last team and the last public team', () => {
    const mixed = state('a', pub('a'), priv('p'));
    expect(removeProjectTeam(mixed, 'p', true)).toEqual({ ok: false, reason: 'hasIssues' });
    expect(removeProjectTeam(mixed, 'a', false)).toEqual({ ok: false, reason: 'lastPublicTeam' });
    expect(removeProjectTeam(state('p', priv('p')), 'p', false)).toEqual({
      ok: false,
      reason: 'lastTeam',
    });
    expect(removeProjectTeam(mixed, 'z', false)).toEqual({ ok: true, change: 'none' });
  });

  it('hands the lead to another public team when the lead team is removed', () => {
    expect(removeProjectTeam(state('a', pub('a'), priv('p'), pub('b')), 'a', false)).toEqual({
      ok: true,
      change: 'remove',
      leadTeamId: 'b',
    });
  });
});

describe('project fields', () => {
  it('trims names and limits them to 120 characters', () => {
    expect(projectNameSchema.parse('  Launch ')).toBe('Launch');
    expect(projectNameSchema.safeParse('   ').success).toBe(false);
    expect(milestoneNameSchema.safeParse('x'.repeat(120)).success).toBe(true);
    expect(milestoneNameSchema.safeParse('x'.repeat(121)).success).toBe(false);
  });

  it('refuses a target date before the start date', () => {
    expect(projectDatesProblem('2026-12-16', '2026-12-15')).toBeDefined();
    expect(projectDatesProblem('2026-12-16', '2026-12-16')).toBeUndefined();
    expect(projectDatesProblem(null, '2026-12-15')).toBeUndefined();
  });

  it('sets and clears the closing instants with the status', () => {
    const none = { completedAt: null, canceledAt: null };
    expect(projectStatusTimestamps('completed', 5, none)).toEqual({
      completedAt: 5,
      canceledAt: null,
    });
    expect(projectStatusTimestamps('completed', 9, { completedAt: 5, canceledAt: null })).toEqual({
      completedAt: 5,
      canceledAt: null,
    });
    expect(projectStatusTimestamps('paused', 9, { completedAt: 5, canceledAt: null })).toEqual(
      none,
    );
  });
});

describe('projectProgress', () => {
  it('counts overall and per milestone, without Canceled and Duplicate', () => {
    const progress = projectProgress([
      { category: 'completed', points: 3, milestoneId: 'm1' },
      { category: 'started', points: 2, milestoneId: null },
      { category: 'canceled', points: 8, milestoneId: 'm2' },
    ]);
    expect(progress.overall.scope).toEqual({ count: 2, points: 5 });
    expect(progress.milestones.get('m1')?.completed).toEqual({ count: 1, points: 3 });
    expect(progress.milestones.has('m2')).toBe(false);
  });
});

describe('project visibility (properties)', () => {
  const all = [pub('a'), pub('b'), pub('c'), priv('p'), priv('q')];
  const team = fc.constantFrom(...all);
  const step = fc.oneof(
    fc.record({ kind: fc.constant('add' as const), team, confirm: fc.boolean() }),
    fc.record({ kind: fc.constant('issue' as const), team }),
    fc.record({ kind: fc.constant('remove' as const), team, hasIssues: fc.boolean() }),
  );

  it('keep a valid team set, and never turn a public project private', () => {
    fc.assert(
      fc.property(team, fc.array(step, { maxLength: 60 }), (first, steps) => {
        let current: ProjectTeamsState = state(first.id, first);
        for (const action of steps) {
          const wasPublic = projectKind(current.teams) === 'public';
          if (action.kind === 'add') {
            const decision = addProjectTeam(current, action.team, {
              confirmPublic: action.confirm,
            });
            if (decision.ok && decision.change === 'add') {
              if (!wasPublic) expect(action.confirm).toBe(true);
              current = { leadTeamId: decision.leadTeamId, teams: [...current.teams, action.team] };
            }
          } else if (action.kind === 'issue') {
            const decision = issueJoinsProject(current, action.team);
            if (decision.ok && decision.addTeam) {
              current = { ...current, teams: [...current.teams, action.team] };
            }
            if (!wasPublic) expect(projectKind(current.teams)).toBe('private');
          } else {
            const decision = removeProjectTeam(current, action.team.id, action.hasIssues);
            if (decision.ok && decision.change === 'remove') {
              current = {
                leadTeamId: decision.leadTeamId,
                teams: current.teams.filter((t) => t.id !== action.team.id),
              };
            }
          }
          expect(isValidProjectTeams(current.leadTeamId, current.teams)).toBe(true);
          if (wasPublic) expect(projectKind(current.teams)).toBe('public');
        }
      }),
      propertyParameters({ seed: 33_004, numRuns: 500 }, { full: true }),
    );
  });
});
