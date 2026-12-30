// Shared by the jsdom tests of the issue page (`issue-page-keys.test.tsx`,
// `issue-not-found.test.tsx`): a replica with observable issue rows (a remote change re-renders
// the page), a store that records what is dispatched, and the page mounted on a real router.
import { userActor, type Actor } from '@surface/domain';
import { Issue, Label, Team, TeamMembership, User, WorkflowStatus } from '@surface/domain/model';
import type { MutationOutcome, SyncStore } from '@surface/sync-client';
import { NO_CONTENT } from './content-stub.js';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useParams,
  type AnyRouter,
} from '@tanstack/react-router';
import { SyncStoreProvider } from '@surface/sync-react';
import { TooltipProvider } from '@surface/ui';
import { observable, runInAction, type IObservableArray } from 'mobx';
import { act, createContext, useContext, useEffect, type ReactNode, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AppModel } from '../src/app/AppModel.js';
import { AuthState, type Session } from '../src/app/auth.js';
import { AppContext } from '../src/app/context.js';
import { TargetContext, TargetStore } from '../src/command-menu/context.js';
import type { IssueApi } from '../src/features/issues/issue-api.js';
import { IssueApiContext } from '../src/features/issues/issue-api.js';
import { IssuePage, type Embedded } from '../src/features/issues/IssuePage.js';
import { ShellContext } from '../src/shell/ShellContext.js';
import { ShellStore } from '../src/shell/ShellStore.js';
import type { CommandRegistry } from '../src/commands/registry.js';
import { ShortcutProvider, useCommandRegistry } from '../src/shortcuts/ShortcutProvider.js';
import { SHORTCUTS, type Shortcut } from '../src/shortcuts/registry.js';

export const TEAM = '0192f0c1-7e5a-7b3c-9d4e-0000000000e1';
export const STATUS = '0192f0c1-7e5a-7b3c-9d4e-0000000000c1';
export const ISSUE_A = '0192f0c1-7e5a-7b3c-9d4e-0000000000b1';
export const ISSUE_B = '0192f0c1-7e5a-7b3c-9d4e-0000000000b2';
export const ISSUE_C = '0192f0c1-7e5a-7b3c-9d4e-0000000000b3';
/** A user whose id is a uuid, for content rows (pass it as `users`). */
export const IRIS_ID = '0192f0c1-7e5a-7b3c-9d4e-0000000000a2';
export const IRIS: Row = {
  id: IRIS_ID,
  name: 'Iris West',
  displayName: 'Iris',
  email: 'i@x.test',
  active: true,
};
/** In a source list but not in the replica. */
export const UNHELD = '0192f0c1-7e5a-7b3c-9d4e-0000000000b9';

export type Row = Record<string, unknown>;

export const issueRow = (id: string, number: number | null, extra: Row = {}): Row => ({
  id,
  teamId: TEAM,
  number,
  title: 'Login page flickers',
  statusId: STATUS,
  priority: 2,
  assigneeId: 'u-ada',
  labelIds: [],
  estimate: null,
  dueDate: null,
  creatorId: 'u-ada',
  archivedAt: null,
  deletedAt: null,
  createdAt: '2026-11-06T10:00:00.000Z',
  updatedAt: '2026-11-12T10:00:00.000Z',
  ...extra,
});

const teamRow: Row = {
  id: TEAM,
  key: 'ENG',
  name: 'Engineering',
  private: false,
  estimateScale: 'fibonacci',
  estimateExtended: false,
  estimateAllowZero: false,
};

export type Dispatched = { readonly op: string; readonly input: unknown };

/** The fake store's `clientId`: its mutations' keys are `tab-1:<seq>`. */
export const FAKE_CLIENT_ID = 'tab-1';

export const NO_PRESENCE = {
  open: () => ({ changed: () => undefined, close: () => undefined }),
  users: () => [],
};

export class FakeApp extends AppModel {
  readonly #teams: IObservableArray<Row>;
  readonly #store: SyncStore;
  #packet = 0;
  /** The fake queue's last `seq`; tests pushing their own entries use 1000 and up. */
  #seq = 0;
  readonly dispatched: Dispatched[] = [];
  /**
   * The rejections the store would hand to the shell's `onRejected` (its toast): those whose
   * dispatch didn't say it shows them itself (`reportRejection`), like the store's queue.
   */
  readonly shellReports: { readonly op: string; readonly message: string }[] = [];
  /** The teams the page opened (`store.openTeam`), in order. */
  readonly opened: string[] = [];
  readonly issues: IObservableArray<Row>;
  /** The store's unconfirmed mutations (`store.pending`), observable. */
  readonly pending = observable.array<{
    clientId?: string;
    localKey?: string;
    seq: number;
    op: string;
    input?: unknown;
  }>([], {
    deep: false,
  });
  /** `store.recentPackets`, newest first, observable (PLAN-015 S4: the archive page, E5). */
  readonly packets = observable.array<{
    id: number;
    action: 'I' | 'U' | 'A' | 'V' | 'D';
    model: string;
    rowId: string;
    teamId?: string;
    appliedAt: number;
  }>([], { deep: false });
  /** `store.status`, observable: `loading` while a resync replaces the replica. */
  readonly status = observable.box<string>('ready');
  /** `store.teamLoadState` of every team, observable. */
  readonly teamState = observable.box<string>('ready');
  /** `store.connection`, observable. */
  readonly connection = observable.box<string>('online');
  /** The actor's role (`app.isAdmin`). */
  readonly #role: 'admin' | 'member';
  /** `store.queueLost`, observable: another tab took the queue over. */
  readonly queueLost = observable.box(false);
  /** The store's recent rejections (`store.rejections`), observable. */
  readonly rejections = observable.array<{
    clientId?: string;
    localKey?: string;
    seq: number;
    op: string;
    input: unknown;
    code: string;
    message: string;
  }>([], { deep: false });

  constructor(options: {
    issues: readonly Row[];
    teams?: readonly Row[];
    statuses?: readonly Row[];
    labels?: readonly Row[];
    /** The store's `content` (`content-stub.ts`); `NO_CONTENT` by default. */
    content?: unknown;
    /** More users (content rows name users by uuid: `IRIS`). */
    users?: readonly Row[];
    /** How a dispatch ends; confirmed by default. */
    answer?: (op: string, input: unknown) => Promise<MutationOutcome>;
    /** The store's `presence`; nobody else by default. */
    presence?: unknown;
    /** The signed-in user's role; Member by default. */
    role?: 'admin' | 'member';
    /** More models' rows, like the Inbox's notifications (an observable array stays one). */
    rows?: readonly (readonly [unknown, readonly Row[]])[];
  }) {
    const unused = () => Promise.reject(new Error('unused'));
    super(new AuthState({ capabilities: unused, session: unused, login: unused, logout: unused }));
    this.#role = options.role ?? 'member';
    this.issues = observable.array(
      options.issues.map((row) => observable({ ...row })),
      { deep: false },
    );
    const teams = observable.array([...(options.teams ?? [teamRow])], { deep: false });
    this.#teams = teams;
    const byModel = new Map<unknown, readonly Row[]>([
      [Team, teams],
      [
        TeamMembership,
        (options.teams ?? [teamRow]).map((t) => ({ teamId: t['id'], userId: 'u-ada' })),
      ],
      [
        User,
        [
          {
            id: 'u-ada',
            name: 'Ada Lovelace',
            displayName: 'Ada',
            email: 'a@x.test',
            active: true,
          },
          ...(options.users ?? []),
        ],
      ],
      [
        WorkflowStatus,
        options.statuses ?? [
          { id: STATUS, teamId: TEAM, name: 'In Progress', category: 'started', color: 'yellow' },
        ],
      ],
      [Label, options.labels ?? []],
      [Issue, this.issues],
      ...(options.rows ?? []),
    ]);
    const queueLost = this.queueLost;
    const connection = this.connection;
    const status = this.status;
    const teamState = this.teamState;
    this.#store = {
      recentPackets: this.packets,
      followedTeams: new Set(teams.map((t) => t['id'])),
      get status() {
        return status.get();
      },
      teamLoadState: () => teamState.get(),
      get queueLost() {
        return queueLost.get();
      },
      get connection() {
        return connection.get();
      },
      clientId: FAKE_CLIENT_ID,
      rejections: this.rejections,
      pending: this.pending,
      content: options.content ?? NO_CONTENT,
      presence: options.presence ?? NO_PRESENCE,
      // Like the store's queue: a `(clientId, seq)` (`onQueued`), an unconfirmed entry in
      // `pending` until the answer, which settles the dispatch.
      dispatch: (
        op: { name: string },
        input: unknown,
        dispatchOptions?: {
          onQueued?: (key: { clientId: string; seq: number; localKey: string }) => void;
          reportRejection?: () => boolean;
        },
      ) => {
        this.dispatched.push({ op: op.name, input });
        this.#seq += 1;
        const seq = this.#seq;
        const localKey = `${FAKE_CLIENT_ID}:${String(seq)}`;
        dispatchOptions?.onQueued?.({ clientId: FAKE_CLIENT_ID, seq, localKey });
        runInAction(() => {
          this.pending.push({ seq, localKey, op: op.name, input });
        });
        const answer: Promise<MutationOutcome> =
          options.answer?.(op.name, input) ?? Promise.resolve({ status: 'confirmed' });
        return answer.then((outcome) => {
          runInAction(() => {
            this.pending.replace(this.pending.filter((entry) => entry.seq !== seq));
          });
          if (outcome.status === 'rejected' && (dispatchOptions?.reportRejection?.() ?? true)) {
            this.shellReports.push({ op: op.name, message: outcome.error.message });
          }
          return outcome;
        });
      },
      openTeam: (teamId: string) => {
        this.opened.push(teamId);
      },
      // The team of an issue a restore brought back is a member team here: loaded already.
      whenTeamLoaded: () => Promise.resolve('ready'),
      pool: {
        onRowChange: () => () => undefined,
        all: (model: unknown) => byModel.get(model) ?? [],
        get: (model: unknown, id: string) =>
          (byModel.get(model) ?? []).find((row) => row['id'] === id),
        findBy: (model: unknown, field: string, value: unknown) =>
          (byModel.get(model) ?? []).filter((row) => row[field] === value),
      },
    } as unknown as SyncStore;
  }

  /** A change that arrives from the server. */
  remote(id: string, change: Row): void {
    const row = this.issues.find((r) => r['id'] === id);
    if (row === undefined) throw new Error('no such issue');
    runInAction(() => Object.assign(row, change));
  }

  /** Access to a private team is taken away: its rows and its issues leave the replica. */
  loseTeam(teamId: string): void {
    runInAction(() => {
      this.#teams.replace(this.#teams.filter((team) => team['id'] !== teamId));
      this.issues.replace(this.issues.filter((row) => row['teamId'] !== teamId));
    });
  }

  /**
   * The issue leaves the replica. `packet`: what the client is told, in the same step (`U` a
   * delete, `A` an archive, `D` out of sight or purged); null: nothing is said, as when a team is
   * unloaded or a resync leaves it out.
   */
  removeIssue(id: string, packet: 'U' | 'A' | 'D' | null = null): void {
    runInAction(() => {
      this.issues.replace(this.issues.filter((row) => row['id'] !== id));
      if (packet === null) return;
      this.#packet += 1;
      this.packets.unshift({
        id: this.#packet,
        action: packet,
        model: 'Issue',
        rowId: id,
        appliedAt: 0,
      });
    });
  }

  override get store(): SyncStore | null {
    return this.#store;
  }

  override get session(): Session {
    return { userId: 'u-ada', workspaceId: 'w-1' };
  }

  override actor = (): Actor | null =>
    userActor({
      userId: 'u-ada',
      role: this.#role,
      memberships: [{ teamId: TEAM, private: false }],
    });
}

/** The M1 keys are in the registry but outside the build until a slice raises it (S1). */
const ALL_KEYS: readonly Shortcut[] = SHORTCUTS.map((binding) => ({
  ...binding,
  milestone: 'M0' as const,
}));

// jsdom has no layout or media queries: Radix and the layout hooks ask for these.
class NoResize {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
export function installDomShims(): void {
  globalThis.ResizeObserver ??= NoResize;
  window.scrollTo = () => undefined;
  if (typeof window.matchMedia !== 'function') {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({
        matches: false,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }),
    });
  }
}

/**
 * The sync store the shell provides around every page (`ShellRoute`): parts of the issue page
 * read it through the sync hooks. Every mount of the page in a test goes through this.
 */
export function AppProviders({ app, children }: { app: AppModel; children: ReactNode }) {
  const store = app.readyStore;
  if (store === null) throw new Error('the test app has no ready store');
  return (
    <AppContext value={app}>
      <SyncStoreProvider store={store}>{children}</SyncStoreProvider>
    </AppContext>
  );
}

const Inside = createContext<Embedded | undefined>(undefined);

function IssueRoute() {
  const ref: unknown = useParams({
    strict: false,
    select: (params: Record<string, unknown>) => params['ref'],
  });
  return <IssuePage issueRef={typeof ref === 'string' ? ref : ''} embedded={useContext(Inside)} />;
}

export type Mounted = {
  readonly router: AnyRouter;
  readonly host: HTMLElement;
  /** The page's command registry, to ask what the menu and the keys would offer. */
  readonly registry: () => CommandRegistry | undefined;
  unmount(): Promise<void>;
};

/** Hands the command registry to the test. */
function RegistryProbe({ onRegistry }: { onRegistry: (registry: CommandRegistry) => void }) {
  const registry = useCommandRegistry();
  useEffect(() => {
    onRegistry(registry);
  }, [onRegistry, registry]);
  return null;
}

/**
 * The page on a memory router: the list at `/team/ENG` first, then the issue `ref` on top of it
 * (so Back has somewhere to go), with `state` as a list leaves it.
 */
export async function mountIssuePage(options: {
  app: AppModel;
  ref: string;
  api?: IssueApi;
  state?: Record<string, unknown>;
  /** Under React's StrictMode, which mounts every effect twice. */
  strict?: boolean;
  /** Shows the page as a split view's detail column does. */
  embedded?: Embedded;
}): Promise<Mounted> {
  const rootRoute = createRootRoute();
  const issueRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: 'issue/$ref',
    component: IssueRoute,
  });
  const issueSlugRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: 'issue/$ref/$slug',
    component: IssueRoute,
  });
  const list = createRoute({
    getParentRoute: () => rootRoute,
    path: 'team/$key',
    component: () => <p>The list</p>,
  });
  const home = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component: () => <p>Home</p>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([issueRoute, issueSlugRoute, list, home]),
    history: createMemoryHistory({ initialEntries: ['/team/ENG'] }),
    origin: 'http://localhost',
    isServer: false,
    scrollRestoration: false,
  });
  await router.load();
  await router.navigate({
    to: '/issue/$ref',
    params: { ref: options.ref },
    ...(options.state === undefined ? {} : { state: options.state }),
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root: Root = createRoot(host);
  const api: IssueApi = options.api ?? { get: () => new Promise(() => undefined) };
  const holder: { registry?: CommandRegistry } = {};
  const onRegistry = (registry: CommandRegistry) => {
    holder.registry = registry;
  };
  await act(async () => {
    const tree = (
      <AppProviders app={options.app}>
        <IssueApiContext value={api}>
          <ShellContext value={new ShellStore(null)}>
            <TargetContext value={new TargetStore()}>
              <ShortcutProvider bindings={ALL_KEYS}>
                <RegistryProbe onRegistry={onRegistry} />
                {/* The shell's overlays provide it; the comment cards' tooltips need it. */}
                <TooltipProvider>
                  <Inside value={options.embedded}>
                    <RouterProvider router={router} />
                  </Inside>
                </TooltipProvider>
              </ShortcutProvider>
            </TargetContext>
          </ShellContext>
        </IssueApiContext>
      </AppProviders>
    );
    root.render(options.strict === true ? <StrictMode>{tree}</StrictMode> : tree);
    await Promise.resolve();
  });
  return {
    router,
    host,
    registry: () => holder.registry,
    async unmount() {
      await act(async () => {
        root.unmount();
        await Promise.resolve();
      });
      host.remove();
    },
  };
}

/** Runs `change` inside `act` and lets the effects and promises it started settle. */
export async function inAct(change: () => void): Promise<void> {
  await act(async () => {
    change();
    await Promise.resolve();
  });
}

export function keydown(target: Element, key: string, init: KeyboardEventInit = {}): Promise<void> {
  return inAct(() => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
    );
  });
}

export function setValue(input: HTMLInputElement, value: string): Promise<void> {
  return inAct(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
