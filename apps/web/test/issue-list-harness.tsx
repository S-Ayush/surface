// Shared by the issue list page tests (jsdom): a replica with two teams, statuses and issues held
// in MobX boxes (so a test can change them like a delta would), the page under the providers the
// app gives it, and an issue route that shows the router state it was opened with. Not a test file.
import { userActor, type Actor } from '@surface/domain';
import {
  Cycle,
  Favorite,
  CustomView,
  Issue,
  Label,
  Subscription,
  Team,
  TeamMembership,
  User,
  ViewPreference,
  WorkflowStatus,
} from '@surface/domain/model';
import { OverlayProvider } from '@surface/ui';
import { SyncStoreProvider } from '@surface/sync-react';
import type { SyncStore } from '@surface/sync-client';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useLocation,
  useParams,
} from '@tanstack/react-router';
import { observable, runInAction } from 'mobx';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AppModel } from '../src/app/AppModel.js';
import { AuthState, type Session } from '../src/app/auth.js';
import { AppContext } from '../src/app/context.js';
import { TargetContext, TargetStore } from '../src/command-menu/context.js';
import { readListSource } from '../src/features/issues/focus-model.js';
import { ArchiveScreen } from '../src/features/archive/ArchiveScreen.js';
import { IssueApiContext } from '../src/features/issues/issue-api.js';
import { IssueListPage } from '../src/features/issues/IssueListPage.js';
import { LookupApiContext, type LookupApi } from '../src/features/subscriptions/lookup.js';
import { IssueNavHost } from '../src/features/issues/IssueNavHost.js';
import { CyclePage, TeamCyclesPage } from '../src/features/planning/CyclePages.js';
import { MyIssuesPage } from '../src/features/issues/MyIssuesPage.js';
import type { ListIssue } from '../src/features/issues/list-model.js';
import { LabelPage } from '../src/features/labels/LabelPage.js';
import { NewViewPage, ViewPage } from '../src/features/views/ViewPage.js';
import { ViewsPage } from '../src/features/views/ViewsPage.js';
import { ShellContext } from '../src/shell/ShellContext.js';
import { ShellStore } from '../src/shell/ShellStore.js';
import { ShortcutProvider, useCommandRegistry } from '../src/shortcuts/ShortcutProvider.js';
import type { CommandRegistry } from '../src/commands/registry.js';
import { NO_PRESENCE } from './issue-fixtures.js';
import { FakeIssueApi } from './archive-fixtures.js';
import { recordingContent } from './content-stub.js';
import { DES, DES_DONE, DES_TODO, ENG, ME, STATUSES, issue, uuid } from './issue-list-fixtures.js';

// jsdom has no matchMedia: a wide screen, which never changes.
if (typeof Reflect.get(window, 'matchMedia') !== 'function') {
  Object.defineProperty(window, 'matchMedia', {
    value: (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
}

const AT = '2026-11-13T10:00:00.000Z';

const team = (id: string, key: string, name: string, scale: string) => ({
  id,
  key,
  name,
  icon: null,
  color: 'blue',
  timezone: 'UTC',
  private: false,
  cyclesEnabled: true,
  estimateScale: scale,
  estimateExtended: false,
  estimateAllowZero: false,
  archivedAt: null,
});

export class IssueApp extends AppModel {
  readonly issues = observable.box<readonly ListIssue[]>([], { deep: false });
  readonly #store: SyncStore;
  readonly #connection = observable.box<'online' | 'offline'>('online');
  /** Non-member teams whose partial bootstrap the fake store has applied (`loadTeam`). */
  readonly #loadedTeams = observable.set<string>();
  /** The teams pages opened (`store.openTeam`), in order. */
  readonly opened: string[] = [];
  /** What the list asked the store to prefetch (PLAN-011 S7). */
  readonly content = recordingContent();
  /** The archive page's server and the list footer's count (PLAN-015 S4). */
  readonly api = new FakeIssueApi();
  /** `store.recentPackets`, newest first (PLAN-015 S4). */
  readonly packets = observable.array<{
    id: number;
    action: 'I' | 'U' | 'A' | 'V' | 'D';
    model: string;
    rowId: string;
    teamId?: string;
    appliedAt: number;
  }>([], { deep: false });
  /** Saved views (PLAN-021 S18). */
  readonly views = observable.box<readonly Record<string, unknown>[]>([], { deep: false });
  /** Workspace labels, besides ENG's Perf. */
  workspaceLabels: readonly Record<string, unknown>[] = [];
  /** Teams shown as private. */
  readonly privateTeams = observable.set<string>();
  /** Teams that have left the replica (the viewer lost them). */
  readonly lostTeams = observable.set<string>();
  /** The server's refusal of the next dispatch, if a test sets one. */
  refuseNext: { code: string; message: string } | undefined;
  /** The viewer's stored display choices (SPEC-020 §3.6); set before mounting. */
  readonly displayChoices: unknown[] = [];
  /** The viewer's favorites; set before mounting. */
  readonly favorites: unknown[] = [];
  /** The teams' cycles; set before mounting. */
  readonly cycles: unknown[] = [];
  /** The user's subscription rows (SPEC-040); set before mounting. */
  readonly subscriptions: unknown[] = [];
  /** `issue.lookup` for the Subscribed tab; it gives nothing unless a test sets it. */
  lookup: LookupApi = { lookup: () => Promise.resolve({ ok: true, result: { issues: [] } }) };
  /** More users than Ada and Bob; set before mounting. */
  readonly extraUsers: unknown[] = [];
  /** The operations dispatched (PLAN-012 S6), in order. */
  readonly dispatched: { readonly op: string; readonly input: unknown }[] = [];

  constructor(
    initial: readonly ListIssue[],
    readonly memberOf: readonly string[] = [ENG, DES],
  ) {
    const unused = () => Promise.reject(new Error('unused'));
    super(new AuthState({ capabilities: unused, session: unused, login: unused, logout: unused }));
    this.issues.set(initial);
    const byModel = new Map<unknown, () => readonly unknown[]>([
      [
        Team,
        () =>
          [team(ENG, 'ENG', 'Engineering', 'linear'), team(DES, 'DES', 'Design', 'off')]
            .map((row) => ({ ...row, private: this.privateTeams.has(row.id) }))
            .filter((row) => !this.lostTeams.has(row.id)),
      ],
      [CustomView, () => this.views.get()],
      [TeamMembership, () => this.memberOf.map((teamId) => ({ teamId, userId: ME }))],
      [
        User,
        () => [
          { id: ME, name: 'Ada', displayName: 'ada', email: 'a@example.com', active: true },
          { id: 'u-bob', name: 'Bob', displayName: 'bob', email: 'b@example.com', active: true },
          ...this.extraUsers,
        ],
      ],
      [
        WorkflowStatus,
        () =>
          STATUSES.map((s) => ({
            ...s,
            teamId: s.id === DES_TODO || s.id === DES_DONE ? DES : ENG,
            groups: [],
            createdAt: AT,
          })),
      ],
      [
        Label,
        () => [
          ...['Perf', 'Web'].map((name, index) => ({
            id: uuid(index + 1),
            name,
            color: 'blue',
            teamId: ENG,
            parentId: null,
            isGroup: false,
            exclusive: false,
            archivedAt: null,
          })),
          ...this.workspaceLabels,
        ],
      ],
      [Issue, () => this.issues.get()],
      [ViewPreference, () => this.displayChoices],
      [Cycle, () => this.cycles],
      [Subscription, () => this.subscriptions],
      [Favorite, () => this.favorites],
    ]);
    const connection = this.#connection;
    const loadedTeams = this.#loadedTeams;
    const opened = this.opened;
    const dispatched = this.dispatched;
    const content = this.content;
    const members = this.memberOf;
    this.#store = {
      status: 'ready',
      content,
      recentPackets: this.packets,
      get followedTeams() {
        return new Set(members);
      },
      get connection() {
        return connection.get();
      },
      // The store's rule (sync-client `TeamSubscriptions.loadState`): a member team is in the
      // replica; another is loading until its partial bootstrap, offline if never loaded.
      teamLoadState: (teamId: string) => {
        if (this.memberOf.includes(teamId) || loadedTeams.has(teamId)) return 'ready';
        return connection.get() === 'online' ? 'loading' : 'offline';
      },
      openTeam: (teamId: string) => {
        opened.push(teamId);
      },
      dispatch: (op: { name: string }, input: unknown) => {
        dispatched.push({ op: op.name, input });
        const error = this.refuseNext;
        this.refuseNext = undefined;
        return Promise.resolve(
          error === undefined ? { status: 'confirmed' } : { status: 'rejected', error },
        );
      },
      presence: NO_PRESENCE,
      pool: {
        onRowChange: () => () => undefined,
        all: (model: unknown) => byModel.get(model)?.() ?? [],
        get: (model: unknown, id: string) =>
          (byModel.get(model)?.() ?? []).find((row) => (row as { id?: string }).id === id),
        findBy: (model: unknown, field: string, value: unknown) =>
          (byModel.get(model)?.() ?? []).filter(
            (row) => (row as Record<string, unknown>)[field] === value,
          ),
      },
    } as unknown as SyncStore;
  }

  override get store(): SyncStore {
    return this.#store;
  }

  override get session(): Session {
    return { userId: ME, workspaceId: 'w-1' };
  }

  /** The user's workspace role; Admins may purge (SPEC-015 §5.3). */
  role: 'admin' | 'member' = 'member';

  override actor = (): Actor | null =>
    userActor({
      userId: ME,
      role: this.role,
      memberships: this.memberOf.map((teamId) => ({ teamId, private: false })),
    });

  setIssues(next: readonly ListIssue[]): void {
    runInAction(() => {
      this.issues.set(next);
    });
  }

  /** The fake store applied the team's partial bootstrap. */
  loadTeam(teamId: string): void {
    runInAction(() => {
      this.#loadedTeams.add(teamId);
    });
  }

  setViews(next: readonly Record<string, unknown>[]): void {
    runInAction(() => {
      this.views.set(next);
    });
  }

  setOnline(online: boolean): void {
    runInAction(() => {
      this.#connection.set(online ? 'online' : 'offline');
    });
  }
}

/** The page the issue route shows: the source list it was opened with, as text. */
function IssueProbe() {
  const location = useLocation();
  const source = readListSource(location.state);
  return (
    <div data-testid="issue-route">
      <span data-testid="issue-path">{location.pathname}</span>
      <span data-testid="issue-source">{JSON.stringify(source ?? null)}</span>
    </div>
  );
}

export type Mounted = {
  readonly host: HTMLElement;
  readonly commands: () => CommandRegistry;
  readonly navigate: (href: string) => Promise<void>;
  /** Starts a navigation a blocker may hold. */
  readonly leave: (href: string) => Promise<void>;
  unmount(): Promise<void>;
};

function RegistryProbe({ sink }: { sink: (registry: CommandRegistry) => void }) {
  sink(useCommandRegistry());
  return null;
}

/** Mounts the list routes at `path` under the providers; `/issue/…` shows the probe. */
export async function mountLists(
  app: AppModel,
  path: string,
  /** Shell hosts a test wants beside the page, inside the shortcut provider. */
  hosts?: ReactNode,
): Promise<Mounted> {
  let registry: CommandRegistry | undefined;
  const root = createRootRoute({
    component: function Root(): ReactNode {
      return (
        <>
          <RegistryProbe
            sink={(value) => {
              registry = value;
            }}
          />
          <IssueNavHost />
          <RouterOutlet />
        </>
      );
    },
  });
  const team = createRoute({
    getParentRoute: () => root,
    path: 'team/$key/issues',
    component: function Team() {
      const params: Record<string, unknown> = useParams({ strict: false });
      return <IssueListPage teamKey={typeof params.key === 'string' ? params.key : ''} />;
    },
  });
  // All issues' own address (SPEC-021 D3); the app redirects `/issues` to it.
  const all = createRoute({
    getParentRoute: () => root,
    path: 'team/$key/all',
    component: function All() {
      const params: Record<string, unknown> = useParams({ strict: false });
      return <IssueListPage teamKey={typeof params.key === 'string' ? params.key : ''} />;
    },
  });
  const assigned = createRoute({
    getParentRoute: () => root,
    path: 'my-issues',
    component: () => <MyIssuesPage tab="assigned" />,
  });
  const created = createRoute({
    getParentRoute: () => root,
    path: 'my-issues/created',
    component: () => <MyIssuesPage tab="created" />,
  });
  const subscribed = createRoute({
    getParentRoute: () => root,
    path: 'my-issues/subscribed',
    component: () => <MyIssuesPage tab="subscribed" />,
  });
  const issueRoute = createRoute({
    getParentRoute: () => root,
    path: 'issue/$ref/$slug',
    component: IssueProbe,
  });
  const archive = createRoute({
    getParentRoute: () => root,
    path: 'team/$key/archive',
    component: function Archive() {
      const params: Record<string, unknown> = useParams({ strict: false });
      return (
        <ArchiveScreen teamKey={typeof params.key === 'string' ? params.key : ''} tab="archived" />
      );
    },
  });
  const recentlyDeleted = createRoute({
    getParentRoute: () => root,
    path: 'team/$key/archive/recently-deleted',
    component: function RecentlyDeleted() {
      const params: Record<string, unknown> = useParams({ strict: false });
      return (
        <ArchiveScreen teamKey={typeof params.key === 'string' ? params.key : ''} tab="deleted" />
      );
    },
  });
  const view = createRoute({
    getParentRoute: () => root,
    path: 'view/$id',
    component: function View() {
      const params: Record<string, unknown> = useParams({ strict: false });
      return <ViewPage viewId={typeof params.id === 'string' ? params.id : ''} />;
    },
  });
  const newView = createRoute({
    getParentRoute: () => root,
    path: 'views/new',
    component: NewViewPage,
  });
  const views = createRoute({
    getParentRoute: () => root,
    path: 'views',
    component: () => <ViewsPage />,
  });
  const label = createRoute({
    getParentRoute: () => root,
    path: 'label/$id',
    component: function LabelRoute() {
      const params: Record<string, unknown> = useParams({ strict: false });
      return <LabelPage labelId={typeof params.id === 'string' ? params.id : ''} teamKey={null} />;
    },
  });
  const cycleList = createRoute({
    getParentRoute: () => root,
    path: 'team/$key/cycles',
    component: () => <TeamCyclesPage teamKey="ENG" />,
  });
  const cyclePage = createRoute({
    getParentRoute: () => root,
    path: 'team/$key/cycles/$number',
    component: function OneCycle() {
      const params: Record<string, unknown> = useParams({ strict: false });
      return <CyclePage teamKey="ENG" number={String(params.number)} />;
    },
  });
  const router = createRouter({
    routeTree: root.addChildren([
      team,
      all,
      assigned,
      created,
      subscribed,
      issueRoute,
      archive,
      recentlyDeleted,
      view,
      newView,
      views,
      label,
      cycleList,
      cyclePage,
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
    origin: 'http://localhost',
    isServer: false,
    scrollRestoration: false,
  });
  await router.load();
  const host = document.createElement('div');
  document.body.append(host);
  const mounted: Root = createRoot(host);
  await act(async () => {
    mounted.render(
      <AppContext value={app}>
        <IssueApiContext value={app instanceof IssueApp ? app.api : new FakeIssueApi()}>
          <SyncStoreProvider store={storeOf(app)}>
            <LookupApiContext value={app instanceof IssueApp ? app.lookup : null}>
              <ShellContext value={new ShellStore(null)}>
                <OverlayProvider>
                  <TargetContext value={new TargetStore()}>
                    <ShortcutProvider>
                      {hosts}
                      <RouterProvider router={router} />
                    </ShortcutProvider>
                  </TargetContext>
                </OverlayProvider>
              </ShellContext>
            </LookupApiContext>
          </SyncStoreProvider>
        </IssueApiContext>
      </AppContext>,
    );
    await Promise.resolve();
  });
  return {
    host,
    commands: () => {
      if (registry === undefined) throw new Error('not mounted');
      return registry;
    },
    navigate: async (href) => {
      await act(async () => {
        await router.navigate({ href });
      });
    },
    leave: async (href) => {
      await act(async () => {
        void router.navigate({ href });
        await Promise.resolve();
      });
    },
    unmount: () => {
      act(() => {
        mounted.unmount();
      });
      host.remove();
      return Promise.resolve();
    },
  };
}

/** The app's store, as the shell provides it to pages (`StoreGate`). */
function storeOf(app: AppModel): SyncStore {
  const store = app.store;
  if (store === null) throw new Error('The list harness needs an app with a store.');
  return store;
}

import { Outlet } from '@tanstack/react-router';
function RouterOutlet() {
  return <Outlet />;
}

export { issue };
