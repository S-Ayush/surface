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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModel } from '../src/app/AppModel.js';
import { AuthState, type Session } from '../src/app/auth.js';
import { AppContext } from '../src/app/context.js';
import { TargetContext, TargetStore } from '../src/command-menu/context.js';
import { InboxApiContext, type InboxApi } from '../src/features/inbox/inbox-api.js';
import { InboxHost } from '../src/features/inbox/InboxHost.js';
import { INBOX_READ_AFTER_MS, InboxPage } from '../src/features/inbox/InboxPage.js';
import { ShellContext } from '../src/shell/ShellContext.js';
import { ShellStore } from '../src/shell/ShellStore.js';
import { ShortcutProvider } from '../src/shortcuts/ShortcutProvider.js';

vi.mock('../src/features/issues/IssuePage.js', () => ({
  IssuePage: ({ issueRef }: { issueRef: string }) => (
    <button type="button" data-testid="detail">
      {issueRef}
    </button>
  ),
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
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(at(59)));
});
afterEach(() => {
  unmount?.();
  unmount = undefined;
  window.localStorage.clear();
  vi.useRealTimers();
  Reflect.deleteProperty(document, 'visibilityState');
});

const wait = (ms = 0) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
/** Long enough on a row for it to be marked read. */
const dwell = () => wait(INBOX_READ_AFTER_MS);
const setVisibility = (state: 'hidden' | 'visible') =>
  act(async () => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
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
    router,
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
        await vi.advanceTimersByTimeAsync(0);
      });
    },
    button: (name: string) =>
      [...host.querySelectorAll('button')].find((b) => b.textContent === name),
    click: async (element: HTMLElement | null | undefined) => {
      await act(async () => {
        element?.focus();
        element?.click();
        await vi.advanceTimersByTimeAsync(50);
      });
    },
    empty: () => (document.activeElement as HTMLElement | null)?.textContent ?? '',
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
    // Backspace deletes here (SPEC-040), so no filter bar may share the page (PLAN-021 AC-17).
    expect(document.querySelector('[data-shortcut-scope="filter-bar"]')).toBeNull();

    await page.press('j');
    expect([page.current(), page.focused(), page.detail()]).toEqual(['n1', 'n1', 'i1']);
    await dwell();
    await page.press('j');
    expect([page.current(), page.detail()]).toEqual(['n2', 'i2']);
    await dwell();
    await page.press('k');
    await dwell();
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
    await dwell();
    await page.press('u');
    await dwell();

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
      await vi.advanceTimersByTimeAsync(0);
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
      await vi.advanceTimersByTimeAsync(0);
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

const failing = () =>
  vi.fn<InboxApi['list']>().mockResolvedValue({ ok: false, code: 'X', message: 'no' } as never);

describe('a failed load', () => {
  it('asks again on Try again, and when the window comes back', async () => {
    const list = failing();
    const page = await mount(new InboxApp([note('n9', 'i9', 10)]), { list });
    await wait();
    expect(list).toHaveBeenCalledTimes(1);

    await page.click(page.button('Try again'));
    expect(list).toHaveBeenCalledTimes(2);

    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(list).toHaveBeenCalledTimes(3);
  });
});

describe('when a shown row is marked read', () => {
  it('not while the window is hidden, and once it is visible again', async () => {
    const app = three();
    const page = await mount(app, offlineApi);
    await setVisibility('hidden');
    await page.press('j');
    await dwell();
    expect(reads(app)).toEqual([]);

    await setVisibility('visible');
    await dwell();
    expect(reads(app)).toHaveLength(1);
  });

  it('not for a snoozed row', async () => {
    window.localStorage.setItem('surface.inbox.display', JSON.stringify({ showSnoozed: true }));
    const app = new InboxApp([
      { ...note('n1', 'i1', 30), snoozedUntil: '2099-01-01T00:00:00.000Z' },
    ]);
    const page = await mount(app, offlineApi);
    await page.press('j');
    await dwell();
    expect(app.dispatched).toEqual([]);
  });

  it('not for rows passed by on the way to another', async () => {
    const app = three();
    const page = await mount(app, offlineApi);
    await page.press('j');
    await wait(100);
    await page.press('j');
    await wait(100);
    await page.press('j');
    await dwell();

    expect(reads(app).map(([, input]) => input)).toEqual([{ notifications: ['n3'], read: true }]);
  });
});

describe('focus when the acted-on row goes', () => {
  const one = () => new InboxApp([note('n1', 'i1', 30)]);

  it('moves to the empty state after the only row is deleted or snoozed', async () => {
    const page = await mount(one(), offlineApi);
    await page.press('j');
    await page.press('Backspace');
    expect(document.activeElement).not.toBe(document.body);
    expect(page.empty()).toContain('Nothing in your inbox');
  });

  it('moves to the next row after Delete from the row menu', async () => {
    const page = await mount(three(), offlineApi);
    await page.press('j');
    await act(async () => {
      page.host
        .querySelector('[data-inbox-row="n1"]')
        ?.dispatchEvent(
          new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }),
        );
      await vi.advanceTimersByTimeAsync(50);
    });
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((entry) =>
      entry.textContent?.startsWith('Delete'),
    );
    await page.click(item);

    expect([page.ids(), page.focused()]).toEqual([['n2', 'n3'], 'n2']);
  });

  it('moves to the next row when the action was taken from the detail', async () => {
    const page = await mount(three(), offlineApi);
    await page.press('j');
    await act(async () => {
      page.host.querySelector<HTMLElement>('[data-testid="detail"]')?.focus();
      await vi.advanceTimersByTimeAsync(0);
    });
    await page.press('Backspace');

    expect([page.current(), page.focused()]).toEqual(['n2', 'n2']);
  });

  it('moves to the next row when another device removes it while the detail has focus', async () => {
    const app = three();
    const page = await mount(app, offlineApi);
    await page.press('j');
    await act(async () => {
      page.host.querySelector<HTMLElement>('[data-testid="detail"]')?.focus();
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      runInAction(() => app.rows.set(app.rows.get().slice(1)));
      await vi.advanceTimersByTimeAsync(10);
    });

    expect([page.current(), page.focused()]).toEqual(['n2', 'n2']);
  });
});

describe('the display options and the keys', () => {
  const mixed = () =>
    new InboxApp([note('n1', 'i1', 30), { ...note('n2', 'i2', 20), readAt: at(59) }]);

  it('deletes all read rows with Show read off, saying how many', async () => {
    window.localStorage.setItem('surface.inbox.display', JSON.stringify({ showRead: false }));
    const app = mixed();
    const page = await mount(app, offlineApi);
    expect(page.ids()).toEqual(['n1']);
    await page.press('Backspace', { shiftKey: true });

    expect(app.dispatched).toEqual([['notification.deleteRead', {}]]);
    expect(document.body.textContent).toContain('Deleted 1 read notification');
  });

  it('hides read rows with Show read off, but not the open one as it is read', async () => {
    window.localStorage.setItem('surface.inbox.display', JSON.stringify({ showRead: false }));
    const app = mixed();
    const page = await mount(app, offlineApi);
    expect(page.ids()).toEqual(['n1']);
    await page.press('j');
    await dwell();

    expect(app.dispatched.map(([op]) => op)).toEqual(['notification.markRead']);
    expect(page.ids()).toEqual(['n1']);
  });

  it('keeps the open row where it was with Unread first', async () => {
    window.localStorage.setItem('surface.inbox.display', JSON.stringify({ unreadFirst: true }));
    const app = new InboxApp([
      { ...note('n1', 'i1', 30), readAt: at(59) },
      note('n2', 'i2', 20),
      note('n3', 'i3', 10),
    ]);
    const page = await mount(app, offlineApi);
    expect(page.ids()).toEqual(['n2', 'n3', 'n1']);
    await page.press('j');
    await dwell();
    expect(page.ids()).toEqual(['n2', 'n3', 'n1']);
    await page.press('j');
    expect(page.ids()).toEqual(['n3', 'n1', 'n2']);
  });

  it('marks all read with Alt+U and opens the snooze choices with H', async () => {
    const app = three();
    const page = await mount(app, offlineApi);
    await page.press('u', { altKey: true, code: 'KeyU' });
    expect(app.dispatched.map(([op]) => op)).toEqual(['notification.markAllRead']);

    await page.press('j');
    await page.press('h');
    await wait(50);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Tomorrow');
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((entry) =>
      entry.textContent?.startsWith('Tomorrow'),
    );
    await page.click(option);

    expect(app.dispatched.at(-1)?.[0]).toBe('notification.snooze');
  });

  it('shows rows of records the device lacks as available when online', async () => {
    const app = new InboxApp([note('n9', 'i9', 10)]);
    Reflect.set(app.readyStore, 'connection', 'offline');
    const page = await mount(app, offlineApi);

    expect(page.host.textContent).toContain('Available when online');
  });
});

describe('a list that changes under the person', () => {
  const insert = (app: InboxApp) =>
    act(async () => {
      runInAction(() => app.rows.set([note('n0', 'i1', 50), ...app.rows.get()]));
      await vi.advanceTimersByTimeAsync(0);
    });
  const openMenu = async (page: Awaited<ReturnType<typeof mount>>, id: string) => {
    const row = page.host.querySelector<HTMLElement>(`[data-inbox-row="${id}"]`);
    await act(async () => {
      row?.focus();
      row?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      await vi.advanceTimersByTimeAsync(50);
    });
  };
  const choose = async (label: string) => {
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((entry) =>
      entry.textContent?.startsWith(label),
    );
    expect(item).toBeDefined();
    await act(async () => {
      item?.click();
      await vi.advanceTimersByTimeAsync(50);
    });
  };

  it('keeps focus and Backspace on the same notification when a row arrives above', async () => {
    const app = three();
    const page = await mount(app, offlineApi);
    await page.press('j');
    await page.press('j');
    expect(page.focused()).toBe('n2');
    await insert(app);

    expect(page.focused()).toBe('n2');
    await page.press('Backspace');
    expect(app.dispatched.at(-1)).toEqual(['notification.delete', { notifications: ['n2'] }]);
  });

  it('runs the row menu on the row it opened on when a row arrives above', async () => {
    const app = three();
    const page = await mount(app, offlineApi);
    await openMenu(page, 'n2');
    await insert(app);
    await choose('Delete notification');

    expect(app.dispatched.at(-1)).toEqual(['notification.delete', { notifications: ['n2'] }]);
    expect(page.ids()).toEqual(['n0', 'n1', 'n3']);
    expect(page.focused()).toBe('n3');
  });

  it('keeps focus on the menu’s row once the menu closes', async () => {
    const app = three();
    const page = await mount(app, offlineApi);
    await openMenu(page, 'n2');
    await insert(app);
    await choose('Mark as read');

    expect(app.dispatched.at(-1)).toEqual([
      'notification.markRead',
      { notifications: ['n2'], read: true },
    ]);
    expect(page.focused()).toBe('n2');
  });

  it('acts on the row J moved to, after a row menu and a click elsewhere', async () => {
    const app = three();
    const page = await mount(app, offlineApi);
    await openMenu(page, 'n2');
    await choose('Mark as read');
    act(() => {
      (document.activeElement as HTMLElement | null)?.blur();
    });
    await page.press('j');

    expect([page.current(), page.focused()]).toEqual(['n3', 'n3']);
    await page.press('Backspace');
    expect(app.dispatched.at(-1)).toEqual(['notification.delete', { notifications: ['n3'] }]);
  });

  it('does nothing, and says so, when the menu’s row has gone', async () => {
    const app = three();
    const page = await mount(app, offlineApi);
    await openMenu(page, 'n2');
    await act(async () => {
      runInAction(() => app.rows.set(app.rows.get().filter((row) => row.id !== 'n2')));
      await vi.advanceTimersByTimeAsync(0);
    });
    await choose('Delete notification');

    expect(app.dispatched).toEqual([]);
    expect(document.body.textContent).toContain('no longer in the list');
  });
});

describe('a long inbox', () => {
  it('leaves the list’s scroll alone as the choice moves', async () => {
    const page = await mount(three(), offlineApi);
    const navigate = vi.spyOn(page.router, 'navigate');
    await page.press('j');

    // The router's scroll restoration would otherwise move the list back under the focused row.
    expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ resetScroll: false }));
  });

  it('renders only the rows in view, and keeps the focused one as it moves', async () => {
    const rows = Array.from({ length: 2000 }, (_, i) => ({
      ...note(`n${String(i).padStart(4, '0')}`, 'i1', 0),
      lastEventAt: new Date(Date.parse(at(0)) - i * 1000).toISOString(),
    }));
    const page = await mount(new InboxApp(rows), offlineApi);
    expect(page.ids().length).toBeLessThan(60);

    await page.press('j');
    await page.press('End');
    expect([page.focused(), page.current()]).toEqual(['n1999', 'n1999']);
    expect(page.ids().length).toBeLessThan(60);
  });
});
