/**
 * Custom views and the shared defaults of a team's built-in views (SPEC-021 §4.1, §4.2, §5.1;
 * PLAN-021 S4). Both are eager. Their sync groups follow the scope: a workspace view is in
 * `workspace`, a team view in its team's groups, a personal view in `user:<ownerId>` only, and a
 * `ViewDefault` in its team's groups (permissions.md §2). `groups` is declared like every
 * team-scoped model, so the client can tell which of its groups keep a row.
 *
 * `ViewPreference` and `Favorite` are PLAN-021 S5 and S6.
 */
import { teamGroup, userGroup, WORKSPACE_GROUP } from '../permissions.js';
import { defineModel, ref } from './define-model.js';
import { array, enumOf, json, str, timestamp, uuid } from './fields.js';

/** Who sees a view (SPEC-021 §3.4 item 1). */
export const VIEW_SCOPES = ['workspace', 'team', 'personal'] as const;
export type ViewScopeKind = (typeof VIEW_SCOPES)[number];

/** The built-in tabs of a team's Issues page that have a shared default (SPEC-021 §4.2). */
export const VIEW_TABS = ['all', 'active', 'backlog'] as const;
export type ViewTab = (typeof VIEW_TABS)[number];

/** What a view lists: issues, or projects since M3 (SPEC-021 §4.1, SPEC-034 §4). Never changes. */
export const VIEW_MODELS = ['issue', 'project'] as const;
export type ViewModel = (typeof VIEW_MODELS)[number];

const audit = { createdAt: timestamp(), updatedAt: timestamp() };

export const CustomView = defineModel('CustomView', {
  load: 'eager',
  fields: {
    model: enumOf(VIEW_MODELS),
    /** 1 to 80 characters after trimming; not unique (SPEC-021 §4.1). */
    name: str(),
    /** 0 to 255 characters; empty means none. */
    description: str(),
    /** A Lucide icon name from `VIEW_ICONS`, a single emoji, or null (PLAN-021 S17). */
    icon: str().nullable(),
    /** A preset swatch or `#rrggbb`, or null (PLAN-021 S17). */
    color: str().nullable(),
    scope: enumOf(VIEW_SCOPES),
    /** Set exactly when `scope` is `team`. */
    teamId: uuid().nullable(),
    /** The creator by default; a personal view's owner never changes (SPEC-021 §3.4 item 6). */
    ownerId: uuid(),
    creatorId: uuid(),
    /** A `Filter` tree, stored as written (relative values included). */
    filters: json(),
    /** A `ViewState`. */
    display: json(),
    groups: array(str()),
    ...audit,
  },
  refs: {
    team: ref('Team', 'teamId'),
    owner: ref('User', 'ownerId'),
    creator: ref('User', 'creatorId'),
  },
  indexes: ['teamId', 'ownerId'],
});

export const ViewDefault = defineModel('ViewDefault', {
  load: 'eager',
  fields: {
    teamId: uuid(),
    /** Unique with `teamId`. */
    tab: enumOf(VIEW_TABS),
    /** A `ViewState`. */
    display: json(),
    updatedById: uuid(),
    groups: array(str()),
    ...audit,
  },
  refs: {
    team: ref('Team', 'teamId'),
    updatedBy: ref('User', 'updatedById'),
  },
  indexes: ['teamId'],
});

/** What a team's groups depend on: its id and whether it is private. */
export interface ViewTeamFacts {
  readonly id: string;
  readonly private: boolean;
}

/** A team's groups: `workspace` while public, `team:<id>` once private (permissions.md §2). */
export function viewTeamGroups(team: ViewTeamFacts): string[] {
  return team.private ? [teamGroup(team.id)] : [WORKSPACE_GROUP];
}

/**
 * The one rule for a row that follows its team (a team view, a `ViewDefault`): the team's groups
 * when `team` is the team the row names, none otherwise, so a missing or mismatched team shows
 * the row to nobody.
 */
function teamRowGroups(teamId: string | null | undefined, team?: ViewTeamFacts): string[] {
  return typeof teamId === 'string' && team !== undefined && team.id === teamId
    ? viewTeamGroups(team)
    : [];
}

/**
 * A custom view's sync groups (SPEC-021 §4.1, §5.1). `team` is the view's team, needed for team
 * scope only. Anything that doesn't fit gets no groups, so **nobody** sees the row: an unknown
 * scope, a `teamId` that is set when the scope isn't `team` (or missing when it is), a team that
 * isn't the one the row names, or a personal view with no owner. A personal view is in its
 * owner's `user:` group and no other, so not even an Admin who isn't the owner receives it.
 */
export function customViewGroups(
  view: {
    readonly scope?: unknown;
    readonly teamId?: string | null;
    readonly ownerId?: string | null;
  },
  team?: ViewTeamFacts,
): string[] {
  const hasTeam = typeof view.teamId === 'string';
  switch (view.scope) {
    case 'workspace':
      return hasTeam ? [] : [WORKSPACE_GROUP];
    case 'team':
      return teamRowGroups(view.teamId, team);
    case 'personal':
      return !hasTeam && typeof view.ownerId === 'string' ? [userGroup(view.ownerId)] : [];
    default:
      return [];
  }
}

/** A `ViewDefault`'s groups: its team's, as for a team-scoped view. No team, no groups. */
export function viewDefaultGroups(
  view: { readonly teamId?: string | null },
  team?: ViewTeamFacts,
): string[] {
  return teamRowGroups(view.teamId, team);
}
