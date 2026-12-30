// The route tree (SPEC-005 §3, SPEC-001 §7), code-based (ADR-0004). Public pages render without
// the shell; everything else sits under the pathless `shell` route, whose guard needs a session.
// The guards themselves are app/guards.ts; they run in `beforeLoad` once auth has loaded, and
// again whenever the session changes (followAuth, started by App.tsx).
import { teamTabPath } from '../features/views/team-tab-paths.js';
import { LabelPage } from '../features/labels/LabelPage.js';
import { NewViewPage, ViewPage } from '../features/views/ViewPage.js';
import { ViewsPage } from '../features/views/ViewsPage.js';
import {
  Outlet,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  redirect,
  useLocation,
  useNavigate,
  useParams,
  type ParsedLocation,
  type RouterHistory,
} from '@tanstack/react-router';
import { reaction } from 'mobx';
import { useCallback, useEffect } from 'react';
import { DirectoryPage } from '../features/directory/DirectoryPage.js';
import { ProfilePage } from '../features/directory/ProfilePage.js';
import { profilePath } from '../features/directory/profile-path.js';
import { IssuePage } from '../features/issues/IssuePage.js';
import { ArchiveScreen } from '../features/archive/ArchiveScreen.js';
import { IssueListPage } from '../features/issues/IssueListPage.js';
import { CyclePage, TeamCyclesPage } from '../features/planning/CyclePages.js';
import { ProjectPage } from '../features/planning/ProjectPages.js';
import {
  ProjectsPage,
  ProjectViewPage,
  TeamProjectsPage,
} from '../features/planning/ProjectsList.js';
import { InboxPage } from '../features/inbox/InboxPage.js';
import { DraftsPage } from '../features/issues/DraftsPage.js';
import { MyIssuesPage } from '../features/issues/MyIssuesPage.js';
import { SearchPage } from '../features/search/SearchPage.js';
import { PrefillRoute } from '../features/issues/PrefillRoute.js';
import { NotFoundPage, StandaloneNotFoundPage } from '../pages/NotFoundPage.js';
import { LoginPage } from '../pages/LoginPage.js';
import { PublicPage } from '../pages/PublicPage.js';
import { SettingsPage } from '../pages/SettingsPage.js';
import { TeamHomePage } from '../pages/TeamHomePage.js';
import { SetupPage } from '../routes/setup/SetupPage.js';
import { usePageTitle } from '../shell/usePageTitle.js';
import type { AppModel } from './AppModel.js';
import { AppErrorPage } from './AppErrorPage.js';
import { useApp, useObserved } from './context.js';
import { guard, type Access } from './guards.js';
import type { ScreenId } from './screens.js';
import { SETTINGS, type SettingsSection } from './settings.js';
import { ShellRoute } from './ShellRoute.js';

export type RouterContext = {
  readonly app: AppModel;
  /**
   * The address as typed, from the router's history. The router's own location rewrites queries
   * (repeated keys become JSON, `1.0` becomes `1`), which a pre-filled link must not suffer.
   */
  readonly address: { read(): string | undefined };
};

/** Auth could not be loaded; the root error page says so (AppErrorPage). */
export class AuthUnavailableError extends Error {}

function rawAddress(context: RouterContext, location: ParsedLocation) {
  const typed = context.address.read();
  // Only when it is the same page (a redirect in flight may leave history one step behind).
  const path = typed !== undefined && sameRoute(typed, location.pathname) ? typed : location.href;
  const query = path.split('#', 1)[0]?.split('?').slice(1).join('?') ?? '';
  return { path, next: new URLSearchParams(query).get('next') };
}

const sameRoute = (address: string, pathname: string) => {
  const own = address.split(/[?#]/, 1)[0] ?? '';
  try {
    return decodeURI(own).toLowerCase() === pathname.toLowerCase();
  } catch {
    return false;
  }
};

function guarded(access: Access) {
  return async ({ context, location }: { context: RouterContext; location: ParsedLocation }) => {
    const snapshot = await context.app.auth.ready();
    if (snapshot.status !== 'ready') throw new AuthUnavailableError(snapshot.status);
    const result = guard(
      access,
      // The address as typed, and `next` read from it: safeNext checks the raw text, not what the
      // router's JSON parsing made of it.
      rawAddress(context, location),
      {
        setupComplete: snapshot.capabilities.setupComplete,
        signedIn: snapshot.session !== null,
        loggedOut: snapshot.loggedOut === true,
      },
    );
    // A relative href stays in the app (only a URL with a scheme reloads the document). Admin
    // pages decide in the page, as the role comes from the store (SettingsPage).
    if (result.kind === 'redirect') redirect({ href: result.to, replace: true, throw: true });
  };
}

/**
 * Runs the guards again whenever the session changes after auth has loaded: a logout, or a
 * session the server revoked (SPEC-002 E10), sends the user to /login. Returns the disposer.
 */
export function followAuth(app: AppModel, router: { invalidate(): Promise<void> }): () => void {
  return reaction(
    () => app.auth.snapshot,
    (_next, previous) => {
      // The first load (loading → ready) is the router's own initial load.
      if (previous.status === 'ready') void router.invalidate();
    },
  );
}

const redirectTo = (href: string) => () => {
  redirect({ href, replace: true, throw: true });
};

/** The current route's path params as strings (`token`, `key`). */
function useRouteParams(): Record<string, string> {
  const params: Record<string, unknown> = useParams({ strict: false });
  return Object.fromEntries(
    Object.entries(params).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: Outlet,
  notFoundComponent: StandaloneNotFoundPage,
  errorComponent: AppErrorPage,
});

// Public pages (SPEC-001 §7): no shell. Paths stay literal in each createRoute, so links are
// type-checked against the tree.
function publicScreen(screen: ScreenId, title: string) {
  return function Public() {
    return <PublicPage screen={screen} title={title} params={useRouteParams()} />;
  };
}

const publicRoutes = [
  // PLAN-001 S2's wizard, which has its own page layout.
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/setup',
    beforeLoad: guarded('setup'),
    component: function Setup() {
      usePageTitle('Set up Surface');
      const search = useLocation({ select: (location) => location.searchStr });
      return <SetupPage token={new URLSearchParams(search).get('token')} />;
    },
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/login',
    beforeLoad: guarded('public'),
    component: LoginPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/login/check-email',
    beforeLoad: guarded('public'),
    component: publicScreen('login/check-email', 'Check your email'),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/forgot',
    beforeLoad: guarded('public'),
    component: publicScreen('forgot', 'Reset your password'),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/reset',
    beforeLoad: guarded('public'),
    component: publicScreen('reset', 'Choose a new password'),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/invite/$token',
    beforeLoad: guarded('public'),
    component: publicScreen('invite', 'Join the workspace'),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/login/magic',
    beforeLoad: guarded('public'),
    component: publicScreen('login/magic', 'Logging in'),
  }),
];

// The shell (SPEC-005 §2): signed in; the store opens inside it.
const shellRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'shell',
  beforeLoad: guarded('signed-in'),
  component: ShellRoute,
  notFoundComponent: NotFoundPage,
});

// `/` → the user's home view (SPEC-005 §3): a team, or My issues. It is known once the replica
// is ready; until then the shell shows its progress and `HomeRedirect` waits. Waiting in
// `beforeLoad` instead would hold back the shell that opens the store.
const homeRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/',
  beforeLoad: ({ context }) => {
    const home = context.app.home();
    if (home !== undefined) redirect({ href: home, replace: true, throw: true });
  },
  component: HomeRedirect,
});

function HomeRedirect() {
  const app = useApp();
  const navigate = useNavigate();
  const home = useObserved(useCallback(() => app.home(), [app]));
  useEffect(() => {
    if (home !== undefined) void navigate({ href: home, replace: true });
  }, [home, navigate]);
  return null;
}

const myIssuesRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'my-issues',
  component: function Assigned() {
    return <MyIssuesPage tab="assigned" />;
  },
});

const myIssuesCreatedRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'my-issues/created',
  component: function Created() {
    return <MyIssuesPage tab="created" />;
  },
});

const myIssuesSubscribedRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'my-issues/subscribed',
  component: function Created() {
    return <MyIssuesPage tab="subscribed" />;
  },
});

// Search (SPEC-023 §3.2; PLAN-023 S16). The page reads `?q=` from the address itself.
const searchRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'search',
  component: SearchPage,
});

// The Inbox (SPEC-040 §7, PLAN-040 S6): `?n=` is the open notification.
const inboxRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'inbox',
  component: InboxPage,
});

// The Drafts page (SPEC-012 §3.2, PLAN-012 S5).
const draftsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'drafts',
  component: DraftsPage,
});

// The team's Issues page: three tabs, each its own address (SPEC-021 §3.1). M1's `/issues` keeps
// working and opens All issues, with its `?filter`.
const teamIssuesRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'team/$key/issues',
  beforeLoad: ({ params, location }) => {
    redirect({
      href: `${teamTabPath(params.key, 'all')}${location.searchStr}`,
      replace: true,
      throw: true,
    });
  },
});

const teamAllRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'team/$key/all',
  component: function TeamAllIssues() {
    return <IssueListPage teamKey={useRouteParams().key ?? ''} tab="all" />;
  },
});

const teamActiveRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'team/$key/active',
  component: function TeamActiveIssues() {
    return <IssueListPage teamKey={useRouteParams().key ?? ''} tab="active" />;
  },
});

const teamBacklogRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'team/$key/backlog',
  component: function TeamBacklog() {
    return <IssueListPage teamKey={useRouteParams().key ?? ''} tab="backlog" />;
  },
});

// A saved view (SPEC-021 §3.4; PLAN-021 S18).
const viewRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'view/$id',
  component: function SavedView() {
    return <ViewPage viewId={useRouteParams().id ?? ''} />;
  },
});

const newViewRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'views/new',
  component: NewViewPage,
});

const viewsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'views',
  component: function Views() {
    return <ViewsPage />;
  },
});

const teamViewsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'team/$key/views',
  component: function TeamViews() {
    return <ViewsPage teamKey={useRouteParams().key ?? ''} />;
  },
});

// A label's page (SPEC-021 §3.13; PLAN-021 S21).
const teamLabelRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'team/$key/label/$id',
  component: function TeamLabel() {
    const params = useRouteParams();
    return <LabelPage labelId={params.id ?? ''} teamKey={params.key ?? ''} />;
  },
});

const workspaceLabelRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'label/$id',
  component: function WorkspaceLabel() {
    return <LabelPage labelId={useRouteParams().id ?? ''} teamKey={null} />;
  },
});

// The team archive page (SPEC-015 §3.3, §7; PLAN-015 S4): two tabs, each its own address. There is
// no `/trash` page.
const teamArchiveRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'team/$key/archive',
  component: function TeamArchive() {
    return <ArchiveScreen teamKey={useRouteParams().key ?? ''} tab="archived" />;
  },
});

const teamRecentlyDeletedRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'team/$key/archive/recently-deleted',
  component: function TeamRecentlyDeleted() {
    return <ArchiveScreen teamKey={useRouteParams().key ?? ''} tab="deleted" />;
  },
});

// Cycles and projects (SPEC-032 §7, SPEC-033 §7).
const teamCyclesRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'team/$key/cycles',
  component: function TeamCycles() {
    return <TeamCyclesPage teamKey={useRouteParams().key ?? ''} />;
  },
});

const teamCycleRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'team/$key/cycles/$number',
  component: function TeamCycle() {
    const params = useRouteParams();
    return <CyclePage teamKey={params.key ?? ''} number={params.number ?? ''} />;
  },
});

const projectsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'projects',
  component: ProjectsPage,
});

const projectViewRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'projects/view/$id',
  component: function ProjectViewAddress() {
    return <ProjectViewPage viewId={useRouteParams().id ?? ''} />;
  },
});

const teamProjectsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'team/$key/projects',
  component: function TeamProjects() {
    return <TeamProjectsPage teamKey={useRouteParams().key ?? ''} />;
  },
});

const projectRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'project/$id',
  component: function ProjectAddress() {
    return <ProjectPage projectId={useRouteParams().id ?? ''} />;
  },
});

const projectIssuesRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'project/$id/issues',
  component: function ProjectIssuesAddress() {
    return <ProjectPage projectId={useRouteParams().id ?? ''} tab="issues" />;
  },
});

const teamRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'team/$key',
  component: function TeamHome() {
    return <TeamHomePage teamKey={useRouteParams().key ?? ''} />;
  },
});

// An issue (SPEC-011 §4.1, SPEC-005 §3): `/issue/ENG-42/<slug>`, `/issue/ENG-42`, or `/issue/<id>`
// for a pending issue (Q14). The slug is cosmetic: the page replaces it (E27).
function IssueAddress() {
  return <IssuePage issueRef={useRouteParams().ref ?? ''} />;
}

const issueRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'issue/$ref',
  component: IssueAddress,
});

const issueSlugRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'issue/$ref/$slug',
  component: IssueAddress,
});

// The pre-filled create URL (SPEC-023 §3.9): the composer opens over the page underneath.
const newIssueRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'new',
  component: function NewIssue() {
    return <PrefillRoute teamKey={undefined} />;
  },
});

const teamNewIssueRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'team/$key/new',
  component: function TeamNewIssue() {
    return <PrefillRoute teamKey={useRouteParams().key} />;
  },
});

const settingsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'settings',
  notFoundComponent: NotFoundPage,
});

function settingsScreen(section: SettingsSection) {
  return function Settings() {
    return <SettingsPage section={section} params={useRouteParams()} />;
  };
}

const accountRoute = createRoute({ getParentRoute: () => settingsRoute, path: 'account' });
const teamsRoute = createRoute({ getParentRoute: () => settingsRoute, path: 'teams' });

const profileRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'profiles/$username',
  component: function Profile() {
    return <ProfilePage username={useRouteParams().username ?? ''} tab="assigned" />;
  },
});

const profileCreatedRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'profiles/$username/created',
  component: function ProfileCreated() {
    return <ProfilePage username={useRouteParams().username ?? ''} tab="created" />;
  },
});

// The members directory (SPEC-023 §3.7, PLAN-023 S21). A row opens the member's profile.
const membersRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'members',
  component: function Members() {
    const navigate = useNavigate();
    return (
      <DirectoryPage
        onOpen={(member) => {
          void navigate({ href: profilePath(member.displayName) });
        }}
      />
    );
  },
});

const routeTree = rootRoute.addChildren([
  ...publicRoutes,
  shellRoute.addChildren([
    homeRoute,
    myIssuesRoute,
    myIssuesCreatedRoute,
    myIssuesSubscribedRoute,
    searchRoute,
    draftsRoute,
    inboxRoute,
    teamRoute,
    teamIssuesRoute,
    teamAllRoute,
    teamActiveRoute,
    teamBacklogRoute,
    viewRoute,
    viewsRoute,
    newViewRoute,
    teamViewsRoute,
    teamLabelRoute,
    workspaceLabelRoute,
    teamArchiveRoute,
    teamRecentlyDeletedRoute,
    teamCyclesRoute,
    teamCycleRoute,
    projectsRoute,
    projectViewRoute,
    teamProjectsRoute,
    projectRoute,
    projectIssuesRoute,
    issueRoute,
    issueSlugRoute,
    membersRoute,
    profileRoute,
    profileCreatedRoute,
    newIssueRoute,
    teamNewIssueRoute,
    settingsRoute.addChildren([
      createRoute({
        getParentRoute: () => settingsRoute,
        path: '/',
        beforeLoad: redirectTo('/settings/account/profile'),
      }),
      accountRoute.addChildren([
        createRoute({
          getParentRoute: () => accountRoute,
          path: '/',
          beforeLoad: redirectTo('/settings/account/profile'),
        }),
        createRoute({
          getParentRoute: () => accountRoute,
          path: 'profile',
          component: settingsScreen(SETTINGS.profile),
        }),
        createRoute({
          getParentRoute: () => accountRoute,
          path: 'preferences',
          component: settingsScreen(SETTINGS.preferences),
        }),
        createRoute({
          getParentRoute: () => accountRoute,
          path: 'notifications',
          component: settingsScreen(SETTINGS.notifications),
        }),
        createRoute({
          getParentRoute: () => accountRoute,
          path: 'security',
          component: settingsScreen(SETTINGS.security),
        }),
      ]),
      createRoute({
        getParentRoute: () => settingsRoute,
        path: 'members',
        component: settingsScreen(SETTINGS.members),
      }),
      createRoute({
        getParentRoute: () => settingsRoute,
        path: 'workspace',
        component: settingsScreen(SETTINGS.workspace),
      }),
      createRoute({
        getParentRoute: () => settingsRoute,
        path: 'workspace/api',
        component: settingsScreen(SETTINGS.api),
      }),
      createRoute({
        getParentRoute: () => settingsRoute,
        path: 'workspace/audit-log',
        component: settingsScreen(SETTINGS.auditLog),
      }),
      createRoute({
        getParentRoute: () => settingsRoute,
        path: 'workspace/system',
        component: settingsScreen(SETTINGS.system),
      }),
      createRoute({
        getParentRoute: () => settingsRoute,
        path: 'labels',
        component: settingsScreen(SETTINGS.labels),
      }),
      teamsRoute.addChildren([
        createRoute({
          getParentRoute: () => teamsRoute,
          path: '/',
          component: settingsScreen(SETTINGS.teams),
        }),
        createRoute({
          getParentRoute: () => teamsRoute,
          path: '$key/general',
          component: settingsScreen(SETTINGS.teamGeneral),
        }),
        createRoute({
          getParentRoute: () => teamsRoute,
          path: '$key/members',
          component: settingsScreen(SETTINGS.teamMembers),
        }),
        createRoute({
          getParentRoute: () => teamsRoute,
          path: '$key/workflow',
          component: settingsScreen(SETTINGS.teamWorkflow),
        }),
        createRoute({
          getParentRoute: () => teamsRoute,
          path: '$key/labels',
          component: settingsScreen(SETTINGS.teamLabels),
        }),
        createRoute({
          getParentRoute: () => teamsRoute,
          path: '$key/templates',
          component: settingsScreen(SETTINGS.teamTemplates),
        }),
        createRoute({
          getParentRoute: () => teamsRoute,
          path: '$key/templates/$templateId',
          component: settingsScreen(SETTINGS.teamTemplate),
        }),
        createRoute({
          getParentRoute: () => teamsRoute,
          path: '$key/estimates',
          component: settingsScreen(SETTINGS.teamEstimates),
        }),
        createRoute({
          getParentRoute: () => teamsRoute,
          path: '$key/cycles',
          component: settingsScreen(SETTINGS.teamCycles),
        }),
        createRoute({
          getParentRoute: () => teamsRoute,
          path: '$key/automations',
          component: settingsScreen(SETTINGS.teamAutomations),
        }),
      ]),
    ]),
  ]),
]);

/** Outside a browser (tests): a memory history, an origin, `isServer: false`, no scrolling. */
export type RouterEnvironment = {
  readonly history?: RouterHistory;
  readonly origin?: string;
  readonly isServer?: boolean;
  readonly scrollRestoration?: boolean;
};

/**
 * The query is kept as typed, never parsed. The router's own codec reads a repeated key as a JSON
 * array and `1.0` as `1`, and writes that back when a redirect passes through it (the sign-in
 * `next`), so a pre-filled link would arrive changed (SPEC-023 E22, §3.9). No route reads typed
 * search params: pages read the text (`PrefillRoute`, the guards, the setup token).
 */
const RAW_QUERY = 'raw';
const parseSearch = (query: string): Record<string, unknown> => ({
  [RAW_QUERY]: query.startsWith('?') ? query.slice(1) : query,
});
// Only the typed text goes back out: a search passed as an object (`navigate({ search: {…} })`) is
// ignored. Nothing does that today. Later code that sets a query, such as the URL filters of
// PLAN-021 S14, must build the query string and pass it as the raw query (a `href`).
const stringifySearch = (search: Record<string, unknown>): string => {
  const raw = search[RAW_QUERY];
  return typeof raw === 'string' && raw !== '' ? `?${raw}` : '';
};

export function createAppRouter(app: AppModel, options: RouterEnvironment = {}) {
  const address: RouterContext['address'] = { read: () => undefined };
  const router = createRouter({
    routeTree,
    context: { app, address },
    parseSearch,
    stringifySearch,
    scrollRestoration: true,
    ...options,
  });
  address.read = () => router.history.location.href;
  return router;
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
