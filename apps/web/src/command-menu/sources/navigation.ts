// Navigation commands (SPEC-005 §4.1): the route table plus one "Go to {team}" per live team, and
// "Open team…" (O T), a nested page of teams. Hidden until the shell provides `navigate` (S4).
// The identifier fast path (command-menu §3.1, SPEC-011 §7): `eng-87` puts "Open ENG-87" first.
import { CustomView } from '@surface/domain/model';
import { teamArchivePath } from '../../features/archive/paths.js';
import { typedIdentifier } from '../../features/issues/issue-url.js';
import { OPEN_SYSTEM_STATUS } from '../../features/system/commands.js';
import { favoriteItems } from '../../features/favorites/favorite-items.js';
import { issueSummaries } from '../../features/favorites/favorite-source.js';
import { currentCyclePath, projectChoices } from '../../features/planning/planning-nav.js';
import { viewPath } from '../../features/views/team-tab-paths.js';
import { viewListRows } from '../../features/views/views-list.js';
import { commandTitle } from '../../commands/catalog.js';
import type { Command, CommandContext, CommandPage, CommandSource } from '../model.js';
import { isOffered, type RankedSection } from '../ranking.js';
import { shortcutsFor } from './shortcuts.js';

/** M0 pages (SPEC-005 §3). Later pages add rows here as they land. */
export const NAV_ROUTES: readonly {
  id: string;
  title: string;
  path: string;
  keywords: readonly string[];
}[] = [
  // SPEC-023 §3.2 (`/`).
  {
    id: 'nav:search',
    title: commandTitle('nav:search'),
    path: '/search',
    keywords: ['find', 'advanced search'],
  },
  {
    id: 'nav:my-issues',
    title: 'Go to My issues',
    path: '/my-issues',
    keywords: ['home', 'assigned to me'],
  },
  {
    id: 'nav:inbox',
    title: commandTitle('nav:inbox'),
    path: '/inbox',
    keywords: ['notifications', 'updates'],
  },
  {
    id: 'nav:views',
    title: commandTitle('nav:views'),
    path: '/views',
    keywords: ['saved views', 'custom views', 'filters'],
  },
  {
    id: 'nav:drafts',
    title: 'Go to Drafts',
    path: '/drafts',
    keywords: ['unsent', 'saved issues'],
  },
  {
    id: 'nav:settings',
    title: commandTitle('nav:settings'),
    path: '/settings',
    keywords: ['preferences', 'account', 'workspace'],
  },
  // SPEC-033 §7, SPEC-034 §3 (`G` `P`).
  {
    id: 'nav:projects',
    title: commandTitle('nav:projects'),
    path: '/projects',
    keywords: ['roadmap', 'milestones'],
  },
  // SPEC-023 §3.7 (PLAN-023 S21): the members directory, no sidebar item.
  {
    id: 'nav:members',
    title: 'Go to members',
    path: '/members',
    keywords: ['people', 'directory', 'users', 'team members'],
  },
];

export const teamPath = (key: string) => `/team/${encodeURIComponent(key)}`;

const canNavigate = (ctx: CommandContext) => ctx.navigate !== undefined;

/** On a team's own page its views are the next suggestion after Create issue (SPEC-005 §4.2). */
const onTeam = (teamId: string) => (ctx: CommandContext) =>
  ctx.target.kind === 'team' && ctx.target.ids.includes(teamId);

export function teamsPage(ctx: CommandContext): CommandPage {
  return {
    title: 'Open team',
    placeholder: 'Search teams…',
    empty: 'No teams yet',
    items: () =>
      ctx.teams().map((team) => ({
        id: `team:${team.id}`,
        title: team.name,
        keywords: [team.key],
        run: () => ctx.navigate?.(teamPath(team.key)),
      })),
  };
}

export const OPEN_TEAM: Command = {
  id: 'nav:open-team',
  title: commandTitle('nav:open-team'),
  section: 'navigation',
  keywords: ['switch team', 'team'],
  shortcuts: shortcutsFor('nav:open-team'),
  when: canNavigate,
  page: teamsPage,
};

/** SPEC-034 §3: "Open project…", `O` `P`. Two projects with one name show their team and status. */
export const OPEN_PROJECT: Command = {
  id: 'nav:open-project',
  title: commandTitle('nav:open-project'),
  section: 'navigation',
  keywords: ['projects', 'roadmap'],
  shortcuts: shortcutsFor('nav:open-project'),
  when: (ctx) => canNavigate(ctx) && ctx.store !== null,
  page: (ctx) => ({
    title: 'Open project',
    placeholder: 'Search projects…',
    empty: 'No projects yet',
    items: () =>
      ctx.store === null
        ? []
        : projectChoices(ctx.store.pool).map((project) => ({
            id: project.id,
            title: project.title,
            keywords: project.keywords,
            run: () => ctx.navigate?.(project.path),
          })),
  }),
};

/** The team a navigation command means: the one on screen, else the first. */
const teamOf = (ctx: CommandContext) => {
  const onScreen = /^\/team\/([^/]+)/.exec(ctx.route)?.[1];
  const teams = ctx.teams();
  return (
    teams.find((team) => team.key.toLowerCase() === onScreen?.toLowerCase()) ??
    teams.find((team) => currentCycleOf(ctx, team.key) !== undefined)
  );
};
const currentCycleOf = (ctx: CommandContext, key: string) =>
  ctx.store === null ? undefined : currentCyclePath(ctx.store.pool, key);

/** SPEC-034 §3: `G` `C`, the current cycle of the team on screen. */
export const GO_TO_CURRENT_CYCLE: Command = {
  id: 'nav:current-cycle',
  title: commandTitle('nav:current-cycle'),
  section: 'navigation',
  keywords: ['sprint', 'cycle'],
  shortcuts: shortcutsFor('nav:current-cycle'),
  when: (ctx) => {
    const team = teamOf(ctx);
    return canNavigate(ctx) && team !== undefined && currentCycleOf(ctx, team.key) !== undefined;
  },
  run: (ctx) => {
    const team = teamOf(ctx);
    const path = team === undefined ? undefined : currentCycleOf(ctx, team.key);
    if (path !== undefined) ctx.navigate?.(path);
  },
};

const favoritesOf = (ctx: CommandContext) => {
  const me = ctx.actor?.userId;
  return ctx.store === null || me === undefined
    ? []
    : favoriteItems(ctx.store.pool, me, issueSummaries());
};

/** SPEC-021 §3.10: "Open favorite…", `O` `F`. */
export const OPEN_FAVORITE: Command = {
  id: 'nav:open-favorite',
  title: commandTitle('nav:open-favorite'),
  section: 'navigation',
  keywords: ['favorites', 'starred'],
  shortcuts: shortcutsFor('nav:open-favorite'),
  when: (ctx) => canNavigate(ctx) && favoritesOf(ctx).length > 0,
  page: (ctx) => ({
    title: 'Open favorite',
    empty: 'No favorites yet',
    items: () =>
      favoritesOf(ctx).map((favorite) => ({
        id: favorite.id,
        title: favorite.name,
        run: () => ctx.navigate?.(favorite.href),
      })),
  }),
};

/** SPEC-071 §7: Admins only, no chord. */
export const OPEN_AUDIT_LOG: Command = {
  id: 'nav:audit-log',
  title: 'Open audit log',
  section: 'navigation',
  keywords: ['security', 'events', 'sign-ins', 'who did what'],
  when: (ctx) => canNavigate(ctx) && ctx.actor?.role === 'admin',
  run: (ctx) => ctx.navigate?.('/settings/workspace/audit-log'),
};

/** SPEC-021 §3.5: "Open view…", `O` `V`: every view the replica holds, so only visible ones. */
export const OPEN_VIEW: Command = {
  id: 'nav:open-view',
  title: commandTitle('nav:open-view'),
  section: 'navigation',
  keywords: ['views', 'saved filters'],
  shortcuts: shortcutsFor('nav:open-view'),
  when: (ctx) => canNavigate(ctx) && ctx.store !== null,
  page: (ctx) => ({
    title: 'Open view',
    placeholder: 'Search views…',
    empty: 'No views yet',
    items: () =>
      viewListRows(ctx.store?.pool.all(CustomView) ?? [], null).map((view) => ({
        id: view.id,
        title: view.name,
        // A project view opens the projects page (SPEC-034 §7).
        run: () =>
          ctx.navigate?.(
            view.model === 'project' ? `/projects/view/${view.id}` : viewPath(view.id),
          ),
      })),
  }),
};

export const navigationSource: CommandSource = (ctx) => [
  OPEN_FAVORITE,
  OPEN_VIEW,
  OPEN_PROJECT,
  GO_TO_CURRENT_CYCLE,
  OPEN_SYSTEM_STATUS,
  ...NAV_ROUTES.map((route): Command => ({
    id: route.id,
    title: route.title,
    section: 'navigation',
    keywords: route.keywords,
    shortcuts: shortcutsFor(route.id),
    when: canNavigate,
    run: (c) => c.navigate?.(route.path),
  })),
  OPEN_TEAM,
  ...ctx.teams().map((team): Command => ({
    id: `nav:team:${team.id}`,
    title: `Go to ${team.name}`,
    section: 'navigation',
    keywords: [team.key],
    when: canNavigate,
    run: (c) => c.navigate?.(teamPath(team.key)),
  })),
  // SPEC-012 §3.3 item 1, §3.8: "Go to ENG issues", one per team.
  ...ctx.teams().map((team): Command => ({
    id: `nav:team-issues:${team.id}`,
    title: `Go to ${team.key} issues`,
    section: 'navigation',
    keywords: [team.name, 'issues'],
    when: canNavigate,
    appliesTo: onTeam(team.id),
    run: (c) => c.navigate?.(`${teamPath(team.key)}/all`),
  })),
  // SPEC-021 §3.1 (PLAN-021 S16): the other two built-in views.
  ...ctx.teams().flatMap((team): Command[] => [
    {
      id: `nav:team-active:${team.id}`,
      title: `Go to ${team.key} active issues`,
      section: 'navigation',
      keywords: [team.name, 'active', 'in progress', 'todo'],
      when: canNavigate,
      appliesTo: onTeam(team.id),
      run: (c) => c.navigate?.(`${teamPath(team.key)}/active`),
    },
    {
      id: `nav:team-backlog:${team.id}`,
      title: `Go to ${team.key} backlog`,
      section: 'navigation',
      keywords: [team.name, 'backlog'],
      when: canNavigate,
      appliesTo: onTeam(team.id),
      run: (c) => c.navigate?.(`${teamPath(team.key)}/backlog`),
    },
    {
      id: `nav:team-views:${team.id}`,
      title: `Go to ${team.key} views`,
      section: 'navigation',
      keywords: [team.name, 'saved views', 'custom views'],
      when: canNavigate,
      appliesTo: onTeam(team.id),
      run: (c) => c.navigate?.(`${teamPath(team.key)}/views`),
    },
  ]),
  // SPEC-032 §7.
  ...ctx.teams().map((team): Command => ({
    id: `nav:team-cycles:${team.id}`,
    title: `Go to ${team.key} cycles`,
    section: 'navigation',
    keywords: [team.name, 'cycles', 'sprint'],
    when: canNavigate,
    appliesTo: onTeam(team.id),
    run: (c) => c.navigate?.(`${teamPath(team.key)}/cycles`),
  })),
  // SPEC-015 §7 (PLAN-015 S4): the team archive page's two tabs, one pair per team. `G` `X` is
  // the route's team's (`nav:team-archive`).
  ...ctx.teams().flatMap((team): Command[] => [
    {
      id: `nav:team-archive:${team.id}`,
      title: `Go to archived issues in ${team.key}`,
      section: 'navigation',
      keywords: [team.name, 'archive', 'archived'],
      when: canNavigate,
      appliesTo: onTeam(team.id),
      run: (c) => c.navigate?.(teamArchivePath(team.key)),
    },
    {
      id: `nav:team-recently-deleted:${team.id}`,
      title: `Go to recently deleted issues in ${team.key}`,
      section: 'navigation',
      keywords: [team.name, 'deleted', 'trash', 'restore'],
      when: canNavigate,
      appliesTo: onTeam(team.id),
      run: (c) => c.navigate?.(teamArchivePath(team.key, 'deleted')),
    },
  ]),
  OPEN_AUDIT_LOG,
];

/**
 * "Open ENG-87" for a query like `eng-87` (command-menu §3.1): opens `/issue/ENG-87`, and the
 * issue page adds the slug (SPEC-011 §4.1). An identifier the replica doesn't hold opens the not
 * found page, as a pasted address would.
 */
export function issueFastPath(
  query: string,
  teamKeys: readonly string[] = [],
): Command | undefined {
  const identifier = typedIdentifier(query, teamKeys);
  if (identifier === undefined) return undefined;
  return {
    id: 'nav:open-issue',
    title: `Open ${identifier}`,
    section: 'navigation',
    when: canNavigate,
    run: (c) => c.navigate?.(`/issue/${identifier}`),
  };
}

/** `ranked` with the fast path's command first, in Suggested, when the query is an identifier. */
export function withIssueFastPath(
  ranked: RankedSection[],
  query: string,
  ctx: CommandContext,
): RankedSection[] {
  const command = issueFastPath(
    query,
    ctx.teams().map((team) => team.key),
  );
  if (command === undefined || !isOffered(command, ctx)) return ranked;
  const first = { command, section: 'suggested' as const, score: Infinity, indices: [] };
  const suggested = ranked.find((s) => s.section === 'suggested');
  return [
    { section: 'suggested', items: [first, ...(suggested?.items ?? [])] },
    ...ranked.filter((s) => s.section !== 'suggested'),
  ];
}
