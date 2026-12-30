/**
 * API-key narrowing (SPEC-003 §5, permissions.md §3.5, SPEC-060 §5). The executor runs
 * `keyScopeProblem` at step 3, `narrowToKeyTeams` before resolving, and `refOutsideKeyTeams`
 * right after resolving (step 7).
 */
import {
  keyOperationProblem,
  keyTeamLimit,
  teamGroup,
  type Actor,
  type RefEntity,
  type RefType,
} from '@surface/domain';
import type { AnyOperation, ResolvedRefs } from '@surface/operations';
import type { RefLocation } from './refs/plan.js';

/**
 * `FORBIDDEN` reason when a key may not run this operation at all, else `undefined` (step 3,
 * before the input is read). Session-only operations, the key's permissions and
 * `allowDestructive` are one check in `@surface/domain`, so the catalog (`operations(actor)`),
 * "did you mean" suggestions and this step can never disagree (SPEC-060 §5.2, §5.6).
 */
export function keyScopeProblem(def: AnyOperation, actor: Actor): string | undefined {
  return keyOperationProblem(def, actor);
}

/**
 * The actor as the key sees it: private-team groups, public teams and memberships outside
 * `teamIds` are dropped, so those teams' rows become invisible (`NOT_FOUND`), never `FORBIDDEN`.
 * A public team's issues also reach `user:` groups, so reads narrow by team in SQL too
 * (`visibleTo`, SPEC-011 §5.6).
 */
export function narrowToKeyTeams(actor: Actor): Actor {
  // Only null means every team: an empty list reaches no team (SPEC-060 §4.1).
  const teamIds = keyTeamLimit(actor);
  if (teamIds === null) return actor;
  const allowedGroups = new Set(teamIds.map(teamGroup));
  return {
    ...actor,
    groups: actor.groups.filter((g) => !g.startsWith('team:') || allowedGroups.has(g)),
    publicTeams: actor.publicTeams.filter((id) => teamIds.includes(id)),
    memberOf: actor.memberOf.filter((id) => teamIds.includes(id)),
  };
}

/**
 * Public teams are in the `workspace` group, so narrowing groups can't hide them. This finds
 * the first resolved reference that belongs to a team outside the key's `teamIds`, which the
 * executor reports as `NOT_FOUND` like any other invisible row.
 */
export function refOutsideKeyTeams(
  actor: Actor,
  plan: readonly RefLocation[],
  refs: ResolvedRefs,
): { readonly location: RefLocation; readonly index?: number } | undefined {
  const teamIds = keyTeamLimit(actor);
  if (teamIds === null) return undefined;
  const outside = (type: RefType, row: RefEntity) => {
    const teamId = teamIdOf(type, row);
    return teamId !== null && !teamIds.includes(teamId);
  };
  for (const location of plan) {
    const resolved = refs[location.key];
    if (resolved === undefined) continue;
    if ('id' in resolved) {
      if (outside(location.type, resolved)) return { location };
    } else {
      const index = resolved.findIndex((row) => outside(location.type, row));
      if (index >= 0) return { location, index };
    }
  }
  return undefined;
}

/**
 * Whether one resolved row is outside the key's teams: the rule of `refOutsideKeyTeams` for a
 * single row, also run for every element reference (PLAN-022 S4). `[]` reaches no team, only
 * `null` means every team.
 */
export function rowOutsideKeyTeams(actor: Actor, type: RefType, row: RefEntity): boolean {
  const teamIds = keyTeamLimit(actor);
  if (teamIds === null) return false;
  const teamId = teamIdOf(type, row);
  return teamId !== null && !teamIds.includes(teamId);
}

/** The team a resolved row belongs to, or `null` for workspace-wide rows (users, invites, sessions, files, workspace labels). */
export function teamIdOf(type: RefType, row: RefEntity): string | null {
  switch (type) {
    case 'TeamRef':
      return row.id;
    case 'StatusRef':
    case 'LabelRef':
    case 'CycleRef':
    case 'IssueRef':
    case 'CommentRef':
    case 'AttachmentRef':
    case 'TemplateRef':
      return typeof row.teamId === 'string' ? row.teamId : null;
    case 'UserRef':
    case 'InviteRef':
    case 'SessionRef':
    case 'ApiKeyRef':
    case 'FileRef':
    case 'ProjectRef':
    case 'MilestoneRef':
    case 'InitiativeRef':
    case 'DocumentRef':
    case 'ResourceLinkRef':
    case 'ViewRef':
    case 'FavoriteRef':
    case 'RecentRef':
      // A favorite belongs to a user: its handlers narrow a limited key by the target.
      // Projects and documents span teams; their narrowing lands with those entities (M3).
      return null;
  }
}
