// @vitest-environment jsdom
// SPEC-040 AC-5, E-9, E-13 (§7; PLAN-040 S6): the Inbox by keyboard, its focus when the open row
// leaves, and the rows whose record only the server knows. The embedded issue page is stubbed.
import { Issue, Notification, Team, User, WorkflowStatus } from '@surface/domain/model';
import type { SyncStore } from '@surface/sync-client';
import { SyncStoreProvider } from '@surface/sync-react';
import { OverlayProvider } from '@surface/ui';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { observable, runInAction } from 'mobx';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppModel } from '../src/app/AppModel.js';
import { AuthState, type Session } from '../src/app/auth.js';
import { AppContext } from '../src/app/context.js';
import { TargetContext, TargetStore } from '../src/command-menu/context.js';
import { InboxApiContext, type InboxApi } from '../src/features/inbox/inbox-api.js';
import { InboxHost } from '../src/features/inbox/InboxHost.js';
import { InboxPage } from '../src/features/inbox/InboxPage.js';
import { ShellContext } from '../src/shell/ShellContext.js';
import { ShellStore } from '../src/shell/ShellStore.js';
import { ShortcutProvider } from '../src/shortcuts/ShortcutProvider.js';

// The bindings are M4's; the build's milestone is raised apart from this slice.
vi.mock('../src/shortcuts/milestone.js', () => ({
  BUILD_MILESTONE: 'M4',
  isInBuild: () => true,
}));
vi.mock('../src/features/issues/IssuePage.js', () => ({
  IssuePage: ({ issueRef }: { issueRef: string }) => <p data-testid="detail">{issueRef}</p>,
}));

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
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
Element.prototype.scrollIntoView = () => undefined;

const ME = 'u-me';
const at = (minute: number) => `2026-12-30T10:${String(minute).padStart(2, '0')}:00.000Z`;

const note = (id: string, issueId: string, minute: number) => ({
  id,
  userId: ME,
  issueId,
  projectId: null,
  documentId: null,
  type: 'commented',
  actorId: 'u-ada',
  commentId: null,
  entries: [],
  eventCount: 1,
  lastEventAt: at(minute),
  readAt: null as string | null,
  snoozedUntil: null as string | null,
});

type Row = ReturnType<typeof note>;

class InboxApp extends AppModel {
  readonly rows = observable.box<readonly Row[]>([], { deep: false });
  readonly dispatched: [string, unknown][] = [];
  readonly #store: SyncStore;

  constructor(rows: readonly Row[]) {
    const unused = () => Promise.reject(new Error('unused'));
    super(new AuthState({ capabilities: unused, session: unused, login: unused, logout: unused }));
    this.rows.set(rows);
    const fixed = new Map<unknown, readonly { id: string }[]>([
      [User, [{ id: 'u-ada', displayName: 'Ada' }] as never],
      [Team, [{ id: 't1', key: 'ENG' }] as never],
      [WorkflowStatus, [{ id: 's1', name: 'Todo', category: 'unstarted' }] as never],
      [
        Issue,
        [1, 2, 3].map((n) => ({
          id: `i${n}`,
          teamId: 't1',
          statusId: 's1',
          number: n,
          title: `Issue ${n}`,
          deletedAt: null,
        })),
      ],
    ]);
    const all = (model: unknown) =>
      model === Notification ? this.rows.get() : (fixed.get(model) ?? []);
    this.#store = {
      status: 'ready',
      connection: 'online',
      pool: {
        all,
        get: (model: unknown, id: string) => all(model).find((row) => row.id === id),
      },
      // What the operations' optimistic parts do, as far as these tests need.
      dispatch: (op: { name: string }, input: { notifications?: string[]; read?: boolean }) => {
        this.dispatched.push([op.name, input]);
        const named = (row: Row) => input.notifications?.includes(row.id) === true;
        runInAction(() => {
          if (op.name === 'notification.delete') {
            this.rows.set(this.rows.get().filter((row) => !named(row)));
          } else if (op.name === 'notification.markRead') {
            this.rows.set(
              this.rows
                .get()
                .map((row) => (named(row) ? { ...row, readAt: input.read ? at(59) : null } : row)),
            );
          }
        });
        return Promise.resolve({ status: 'confirmed' });
      },
    } as unknown as SyncStore;
  }

  override get store(): SyncStore {
    return this.#store;
  }

  override get readyStore(): SyncStore {
    return this.#store;
  }

  override get session(): Session {
    return { userId: ME, workspaceId: 'w' };
  }
}

let unmount: (() => void) | undefined;
afterEach(() => {
  unmount?.();
  unmount = undefined;
  window.localStorage.clear();
});

async function mount(app: InboxApp, api: InboxApi) {
  const root = createRootRoute();
  const inbox = createRoute({
    getParentRoute: () => root,
    path: 'inbox',
    component: () => (
      <>
        <InboxHost />
        <InboxPage />
      </>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([inbox]),
    // As the app's router: the query is kept as text, and a `search` object is dropped.
    parseSearch: (query) => ({ raw: query.replace(/^\?/, '') }),
    stringifySearch: (search) => {
      const raw: unknown = search['raw'];
      return typeof raw === 'string' && raw !== '' ? `?${raw}` : '';
    },
    history: createMemoryHistory({ initialEntries: ['/inbox'] }),
    origin: 'http://localhost',
    isServer: false,
    scrollRestoration: false,
  });
  await router.load();
  const host = document.createElement('div');
  document.body.append(host);
  const mounted = createRoot(host);
  await act(async () => {
    mounted.render(
      <AppContext value={app}>
        <SyncStoreProvider store={app.store}>
          <ShellContext value={new ShellStore(null)}>
            <OverlayProvider>
              <TargetContext value={new TargetStore()}>
                <InboxApiContext value={api}>
                  <ShortcutProvider>
                    <RouterProvider router={router} />
                  </ShortcutProvider>
                </InboxApiContext>
              </TargetContext>
            </OverlayProvider>
          </ShellContext>
        </SyncStoreProvider>
      </AppContext>,
    );
    await Promise.resolve();
  });
  unmount = () => {
    act(() => mounted.unmount());
    host.remove();
  };
  const rows = () => [...host.querySelectorAll<HTMLElement>('[data-inbox-row]')];
  return {
    host,
    ids: () => rows().map((row) => row.dataset['inboxRow']),
    current: () =>
      host.querySelector<HTMLElement>('[aria-current="true"][data-inbox-row]')?.dataset['inboxRow'],
    detail: () => host.querySelector('[data-testid="detail"]')?.textContent,
    focused: () => (document.activeElement as HTMLElement | null)?.dataset['inboxRow'],
    press: async (key: string, init: KeyboardEventInit = {}) => {
      await act(async () => {
        (document.activeElement ?? document.body).dispatchEvent(
          new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
        );
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    },
  };
}

const offlineApi: InboxApi = { list: () => Promise.resolve({ ok: true, result: { nodes: [] } }) };
const three = () =>
  new InboxApp([note('n1', 'i1', 30), note('n2', 'i2', 20), note('n3', 'i3', 10)]);
const reads = (app: InboxApp) => app.dispatched.filter(([op]) => op === 'notification.markRead');

describe('the Inbox', () => {
  it('moves with J and K, shows the issue and marks it read once', async () => {
    const app = three();
    const page = await mount(app, offlineApi);
    expect(page.ids()).toEqual(['n1', 'n2', 'n3']);
    expect(page.host.textContent).toContain('3 unread notifications');

    await page.press('j');
    expect([page.current(), page.focused(), page.detail()]).toEqual(['n1', 'n1', 'i1']);
    await page.press('j');
    expect([page.current(), page.detail()]).toEqual(['n2', 'i2']);
    await page.press('k');
    expect(page.current()).toBe('n1');
    expect(reads(app).map(([, input]) => input)).toEqual([
      { notifications: ['n1'], read: true },
      { notifications: ['n2'], read: true },
    ]);
  });

  it('leaves a row unread after U until it is shown again', async () => {
    const app = three();
    const page = await mount(app, offlineApi);
    await page.press('j');
    await page.press('u');

    expect(app.rows.get()[0]?.readAt).toBeNull();
    expect(reads(app)).toHaveLength(2);
  });

  it('selects and focuses the next row after deleting the open one, else the previous', async () => {
    const app = three();
    const page = await mount(app, offlineApi);
    await page.press('j');
    await page.press('j');
    await page.press('Backspace');

    expect(page.ids()).toEqual(['n1', 'n3']);
    expect([page.current(), page.focused()]).toEqual(['n3', 'n3']);
    await page.press('Backspace');
    expect([page.current(), page.focused()]).toEqual(['n1', 'n1']);
    await page.press('Backspace');
    expect(page.host.textContent).toContain('Nothing in your inbox');
  });

  it('moves on when another device removes the open row', async () => {
    const app = three();
    const page = await mount(app, offlineApi);
    await page.press('j');
    await act(async () => {
      runInAction(() => app.rows.set(app.rows.get().slice(1)));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect([page.current(), page.focused()]).toEqual(['n2', 'n2']);
  });

  it('keeps the count with the list when another device reads a row', async () => {
    const app = three();
    const page = await mount(app, offlineApi);
    await act(async () => {
      runInAction(() =>
        app.rows.set(app.rows.get().map((row, i) => (i === 0 ? { ...row, readAt: at(59) } : row))),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(page.ids()).toEqual(['n1', 'n2', 'n3']);
    expect(page.host.querySelectorAll('[data-state="unread"]')).toHaveLength(2);
    expect(page.host.textContent).toContain('2 unread notifications');
  });

  it('asks the server about issues the device lacks, and hides what it leaves out', async () => {
    const app = new InboxApp([note('n1', 'i1', 30), note('n8', 'i8', 20), note('n9', 'i9', 10)]);
    const list = vi.fn<InboxApi['list']>().mockResolvedValue({
      ok: true,
      result: {
        nodes: [
          {
            id: 'n8',
            issue: {
              identifier: 'OPS-8',
              teamKey: 'OPS',
              title: 'Elsewhere',
              status: { name: 'Todo', category: 'unstarted' },
            },
            project: null,
            document: null,
          },
        ],
      } as never,
    });
    const page = await mount(app, { list });
    await page.press('F13');

    expect(list).toHaveBeenCalledExactlyOnceWith(['n8', 'n9']);
    expect(page.ids()).toEqual(['n1', 'n8']);
    expect(page.host.textContent).toContain('OPS-8');
    expect(page.host.textContent).toContain('2 unread notifications');
  });
});
