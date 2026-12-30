// Shared by the members directory tests (jsdom): a fake replica of users, teams and memberships
// held in MobX boxes, and the page mounted under the providers the app gives it. Not a test file.
import type { SyncStore } from '@surface/sync-client';
import { SyncStoreProvider } from '@surface/sync-react';
import { Team, TeamMembership, User } from '@surface/domain/model';
import { OverlayProvider } from '@surface/ui';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useLocation,
} from '@tanstack/react-router';
import { observable, runInAction } from 'mobx';
import { act, StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { AppModel } from '../src/app/AppModel.js';
import { AuthState, type Session } from '../src/app/auth.js';
import { AppContext } from '../src/app/context.js';
import { TargetContext, TargetStore } from '../src/command-menu/context.js';
import type { CommandRegistry } from '../src/commands/registry.js';
import { DirectoryPage } from '../src/features/directory/DirectoryPage.js';
import type { DirectoryMember } from '../src/features/directory/model.js';
import { ShellContext } from '../src/shell/ShellContext.js';
import { ShellStore } from '../src/shell/ShellStore.js';
import { ShortcutProvider, useCommandRegistry } from '../src/shortcuts/ShortcutProvider.js';

// jsdom has no matchMedia: a wide screen, which never changes. `writable` and `configurable` so a
// test can swap in `fakeViewport` (a plain `Reflect.set` on a read-only property fails silently).
if (typeof Reflect.get(window, 'matchMedia') !== 'function') {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
}

/** Whether a media query of `(max-width: Npx)` / `(min-width: Npx)` terms holds at `width`. */
export function widthQueryMatches(query: string, width: number): boolean {
  const terms = [...query.matchAll(/\(\s*(max|min)-width\s*:\s*([\d.]+)px\s*\)/g)];
  if (terms.length === 0) throw new Error(`The fake viewport does not understand "${query}".`);
  return terms.every(([, kind, value]) => {
    const limit = Number(value);
    return kind === 'max' ? width <= limit : width >= limit;
  });
}

/**
 * Replaces `window.matchMedia` with one that answers width queries for a window `width` px wide
 * and tells listeners when `setWidth` changes it. Call `restore` when done.
 */
export function fakeViewport(initial: number): {
  setWidth: (width: number) => void;
  restore: () => void;
} {
  const before: unknown = Reflect.get(window, 'matchMedia');
  let width = initial;
  const listeners = new Set<() => void>();
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      get matches() {
        return widthQueryMatches(query, width);
      },
      media: query,
      addEventListener: (_type: string, listener: () => void) => {
        listeners.add(listener);
      },
      removeEventListener: (_type: string, listener: () => void) => {
        listeners.delete(listener);
      },
    }),
  });
  return {
    setWidth: (next) => {
      width = next;
      listeners.forEach((listener) => {
        listener();
      });
    },
    restore: () => {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: before,
      });
    },
  };
}

export const VIEWER = 'u-viewer';
const AT = '2026-11-13T10:00:00.000Z';

export type FakeUser = {
  id: string;
  name: string;
  displayName: string;
  email: string;
  role?: 'admin' | 'member';
  active?: boolean;
};
export type FakeTeam = { id: string; key: string; color?: string; private?: boolean };
export type FakeMembership = { teamId: string; userId: string };

export class DirectoryApp extends AppModel {
  readonly userRows = observable.box<readonly FakeUser[]>([], { deep: false });
  readonly teamRows = observable.box<readonly FakeTeam[]>([], { deep: false });
  readonly membershipRows = observable.box<readonly FakeMembership[]>([], { deep: false });
  readonly #store: SyncStore;
  /** False until the replica is ready (a cold start): the page shows its header only. */
  readonly #ready = observable.box(true);

  constructor(
    users: readonly FakeUser[],
    teams: readonly FakeTeam[],
    memberships: readonly FakeMembership[],
  ) {
    const unused = () => Promise.reject(new Error('unused'));
    super(new AuthState({ capabilities: unused, session: unused, login: unused, logout: unused }));
    this.userRows.set(users);
    this.teamRows.set(teams);
    this.membershipRows.set(memberships);
    const ready = this.#ready;
    const byModel = new Map<unknown, () => readonly unknown[]>([
      [
        User,
        () =>
          this.userRows.get().map((user) => ({
            role: 'member',
            active: true,
            avatarFileId: null,
            createdAt: AT,
            ...user,
          })),
      ],
      [
        Team,
        () =>
          this.teamRows
            .get()
            .map((team) => ({ color: 'blue', private: false, name: team.key, ...team })),
      ],
      [TeamMembership, () => this.membershipRows.get()],
    ]);
    this.#store = {
      get status() {
        return ready.get() ? 'ready' : 'loading';
      },
      connection: 'offline',
      pool: {
        onRowChange: () => () => undefined,
        all: (model: unknown) => byModel.get(model)?.() ?? [],
        get: (model: unknown, id: string) =>
          (byModel.get(model)?.() ?? []).find((row) => (row as { id?: string }).id === id),
      },
    } as unknown as SyncStore;
  }

  override get store(): SyncStore {
    return this.#store;
  }

  override get session(): Session {
    return { userId: VIEWER, workspaceId: 'w-1' };
  }

  setReady(ready: boolean): void {
    runInAction(() => {
      this.#ready.set(ready);
    });
  }

  setTeams(next: readonly FakeTeam[]): void {
    runInAction(() => {
      this.teamRows.set(next);
    });
  }

  setMemberships(next: readonly FakeMembership[]): void {
    runInAction(() => {
      this.membershipRows.set(next);
    });
  }

  setUsers(next: readonly FakeUser[]): void {
    runInAction(() => {
      this.userRows.set(next);
    });
  }
}

function Probe({ name }: { name: string }) {
  const location = useLocation();
  return <div data-testid={name}>{location.pathname}</div>;
}

export type Mounted = {
  readonly host: HTMLElement;
  readonly commands: () => CommandRegistry;
  readonly opened: DirectoryMember[];
  unmount(): void;
};

function RegistryProbe({ sink }: { sink: (registry: CommandRegistry) => void }) {
  sink(useCommandRegistry());
  return null;
}

/** Mounts `/members` under the providers, with `/settings/members` as a probe page. */
export async function mountDirectory(
  app: DirectoryApp,
  options: { withOpen?: boolean; strict?: boolean } = {},
): Promise<Mounted> {
  let registry: CommandRegistry | undefined;
  const opened: DirectoryMember[] = [];
  const root = createRootRoute({
    component: function Root(): ReactNode {
      return (
        <>
          <RegistryProbe
            sink={(value) => {
              registry = value;
            }}
          />
          <Outlet />
        </>
      );
    },
  });
  const members = createRoute({
    getParentRoute: () => root,
    path: 'members',
    component: () => (
      <DirectoryPage
        {...(options.withOpen === true
          ? {
              onOpen: (member: DirectoryMember) => {
                opened.push(member);
              },
            }
          : {})}
      />
    ),
  });
  const settings = createRoute({
    getParentRoute: () => root,
    path: 'settings/members',
    component: () => <Probe name="settings-members" />,
  });
  const router = createRouter({
    routeTree: root.addChildren([members, settings]),
    history: createMemoryHistory({ initialEntries: ['/members'] }),
    origin: 'http://localhost',
    isServer: false,
    scrollRestoration: false,
  });
  await router.load();
  const host = document.createElement('div');
  document.body.append(host);
  const mounted = createRoot(host);
  await act(async () => {
    const page = (
      <AppContext value={app}>
        <SyncStoreProvider store={app.store}>
          <ShellContext value={new ShellStore(null)}>
            <OverlayProvider>
              <TargetContext value={new TargetStore()}>
                <ShortcutProvider>
                  <RouterProvider router={router} />
                </ShortcutProvider>
              </TargetContext>
            </OverlayProvider>
          </ShellContext>
        </SyncStoreProvider>
      </AppContext>
    );
    mounted.render(options.strict === true ? <StrictMode>{page}</StrictMode> : page);
    await Promise.resolve();
  });
  return {
    host,
    opened,
    commands: () => {
      if (registry === undefined) throw new Error('not mounted');
      return registry;
    },
    unmount: () => {
      act(() => {
        mounted.unmount();
      });
      host.remove();
    },
  };
}
