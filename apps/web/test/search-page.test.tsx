// @vitest-environment jsdom
// The Search page over a replica and a fake server (SPEC-023 §3.2; PLAN-023 S18, S19): peek of a
// row the device doesn't hold, focus and selection when the list changes, what `Mod+K` and the
// property keys act on, filters, the `@` quick filter, bulk selection, relative dates and
// offline then reconnect (AC-12).
import { CommandMenuProvider } from '../src/command-menu/CommandMenuProvider.js';
import { encodeFilterParam } from '@surface/domain';
import type { SearchHit } from '@surface/operations';
import { OverlayProvider } from '@surface/ui';
import { SyncStoreProvider } from '@surface/sync-react';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppContext } from '../src/app/context.js';
import { TargetContext, TargetStore } from '../src/command-menu/context.js';
import type { OperationAnswer } from '../src/features/files/operation.js';
import { IssueApiContext } from '../src/features/issues/issue-api.js';
import type { IssueOutput } from '../src/features/issues/issue-view.js';
import { SearchApiContext } from '../src/features/search/search-api.js';
import type { FetchSearch, SearchRequest } from '../src/features/search/search-server.js';
import { SearchPage } from '../src/features/search/SearchPage.js';
import { setCurrentSearch } from '../src/search/current.js';
import type { SearchService } from '../src/search/service.js';
import { ShellContext } from '../src/shell/ShellContext.js';
import { ShellStore } from '../src/shell/ShellStore.js';
import { ShortcutEngine } from '../src/shortcuts/engine.js';
import { SHORTCUTS } from '../src/shortcuts/registry.js';
import { ShortcutProvider, useCommandRegistry } from '../src/shortcuts/ShortcutProvider.js';
import type { CommandRegistry } from '../src/commands/registry.js';
import { installDomShims, setValue } from './issue-fixtures.js';
import { IssueApp, issue } from './issue-list-harness.js';
import { ENG, uuid } from './issue-list-fixtures.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
installDomShims();
Element.prototype.scrollIntoView = () => undefined;

const AT = '2026-11-12T12:00:00.000Z';
const alpha = issue({ title: 'Login alpha', number: 1 });
const bravo = issue({ title: 'Login bravo', number: 2 });
const REMOTE = uuid(900);

const hit = (issueId: string, number: number, title: string): SearchHit => ({
  issue: {
    id: issueId,
    identifier: `ENG-${String(number)}`,
    teamKey: 'ENG',
    title,
    status: { id: 's', name: 'Todo', category: 'unstarted' },
    priority: 0,
    assignee: null,
    labels: [],
    estimate: null,
    dueDate: null,
    createdAt: AT,
    updatedAt: AT,
    completedAt: null,
    archivedAt: null,
    deletedAt: null,
    deletedBy: null,
    url: `/issue/ENG-${String(number)}`,
    sortOrder: 'a0',
    teamId: ENG,
    creator: { id: 'u', name: 'Ada' },
    startedAt: null,
    canceledAt: null,
  },
  matchedIn: 'title',
  snippet: null,
  comment: null,
  titleHighlights: [],
});
const FAR = hit(REMOTE, 77, 'Login far away');
const ALPHA = hit(alpha.id, 1, alpha.title);
const BRAVO = hit(bravo.id, 2, bravo.title);

/** The local index: every held issue matches everything. */
const service = {
  version: 0,
  incomplete: false,
  unavailable: false,
  subscribe: () => () => undefined,
  query: () =>
    Promise.resolve({
      matches: {
        issue: [alpha, bravo].map((row) => ({ id: row.id, ranges: [] })),
        project: [],
      },
      issueTotal: 2,
    }),
} as unknown as SearchService;

let answer: readonly SearchHit[] | 'slow' = [];
let more = false;
const asked: SearchRequest[] = [];
const fetchSearch: FetchSearch = (request) => {
  asked.push(request);
  if (answer === 'slow') return new Promise(() => undefined);
  return Promise.resolve({
    ok: true,
    result: {
      nodes: answer,
      pageInfo: { hasNextPage: false, endCursor: null },
      totalCount: answer.length,
      totalCountCapped: more,
    },
  });
};

let described: () => Promise<OperationAnswer<IssueOutput>>;
const issueApi = { get: () => described() };
const output = (text: string) =>
  ({
    ok: true,
    result: {
      description: {
        markdown: text,
        json: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] },
      },
    },
  }) as unknown as OperationAnswer<IssueOutput>;

let root: Root | undefined;
let engine: ShortcutEngine | undefined;
let listener: ((event: KeyboardEvent) => void) | undefined;
let registry: CommandRegistry;
let targets: TargetStore;
let app: IssueApp;
const unavailable = vi.fn<(binding: unknown, reason?: string) => void>();

function RegistryProbe({ sink }: { sink: (found: CommandRegistry) => void }) {
  sink(useCommandRegistry());
  return null;
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-11-13T12:00:00.000Z') });
  answer = [];
  more = false;
  asked.length = 0;
  described = () => Promise.resolve(output('Steps from the server'));
  setCurrentSearch(service);
});
afterEach(() => {
  if (listener !== undefined) window.removeEventListener('keydown', listener, { capture: true });
  engine?.dispose();
  act(() => root?.unmount());
  setCurrentSearch(null);
  vi.useRealTimers();
  localStorage.clear();
  document.body.innerHTML = '';
});

const tick = async (ms = 0) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

async function mount(search = '?q=Login', menu = false): Promise<void> {
  window.history.replaceState(null, '', `/search${search}`);
  app = new IssueApp([alpha, bravo]);
  Object.assign(app.store as object, { pending: [], rejections: [] });
  targets = new TargetStore();
  const top = createRootRoute();
  const page = createRoute({
    getParentRoute: () => top,
    path: 'search',
    component: function Page(): ReactNode {
      return <SearchPage />;
    },
  });
  const router = createRouter({
    routeTree: top.addChildren([page]),
    history: createMemoryHistory({ initialEntries: [`/search${search}`] }),
    origin: 'http://localhost',
    isServer: false,
    scrollRestoration: false,
  });
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  const loading = router.load();
  await tick();
  await loading;
  await act(async () => {
    root?.render(
      <AppContext value={app}>
        <IssueApiContext value={issueApi}>
          <SearchApiContext value={fetchSearch}>
            <SyncStoreProvider store={app.store}>
              <ShellContext value={new ShellStore(null)}>
                <OverlayProvider>
                  <TargetContext value={targets}>
                    <ShortcutProvider>
                      <RegistryProbe
                        sink={(found) => {
                          registry = found;
                        }}
                      />
                      {menu ? (
                        <CommandMenuProvider actor={app.actor} store={app.store} teams={() => []}>
                          {null}
                        </CommandMenuProvider>
                      ) : null}
                      <RouterProvider router={router} />
                    </ShortcutProvider>
                  </TargetContext>
                </OverlayProvider>
              </ShellContext>
            </SyncStoreProvider>
          </SearchApiContext>
        </IssueApiContext>
      </AppContext>,
    );
    await Promise.resolve();
  });
  engine = new ShortcutEngine({
    platform: 'mac',
    bindings: SHORTCUTS,
    commands: registry,
    overlay: { topLayer: () => undefined, isOverlayEscape: () => false },
    pageScopes: () => [],
    hints: { sequence: vi.fn(), unavailable, clear: vi.fn() },
  });
  const current = engine;
  listener = (event) => {
    current.handleKeydown(event);
  };
  window.addEventListener('keydown', listener, { capture: true });
  await tick();
}

const field = () => {
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Search"]');
  if (input === null) throw new Error('no field');
  return input;
};
const row = (rowId: string) => {
  const element = document.querySelector<HTMLElement>(`[data-id="${rowId}"]`);
  if (element === null) throw new Error(`no row ${rowId}`);
  return element;
};
const focus = async (element: HTMLElement) => {
  await act(async () => {
    element.focus();
    await Promise.resolve();
  });
};
const press = async (init: KeyboardEventInit) => {
  await act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
    );
    await Promise.resolve();
  });
};
const click = async (element: Element | null | undefined) => {
  if (!(element instanceof HTMLElement)) throw new Error('nothing to click');
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
};
const button = (name: string) =>
  [...document.querySelectorAll('button')].find(
    (b) => b.textContent === name || b.getAttribute('aria-label') === name,
  );
const type = async (value: string) => {
  await setValue(field(), value);
  await tick();
};
const text = () => document.body.textContent ?? '';
const selecting = () => document.querySelectorAll('[data-checked]').length;
const peek = () => document.querySelector('aside[aria-label^="Peek"]')?.textContent ?? '';
const peekKey = { key: ' ', code: 'Space' };

describe('peek of a row the device does not hold', () => {
  it('shows the description the server gives', async () => {
    answer = [FAR];
    await mount();
    await tick(200);
    await focus(row(REMOTE));
    await press(peekKey);
    await tick();
    expect(peek()).toContain('Steps from the server');
    expect(peek()).not.toContain('No description');
  });

  it('reads its mentions as their chips do, telling nothing about an unseen one', async () => {
    const mention = (id: string) => ({ type: 'mention', attrs: { kind: 'issue', id } });
    described = () =>
      Promise.resolve({
        ok: true,
        result: {
          description: {
            markdown: '',
            json: {
              type: 'doc',
              content: [
                {
                  type: 'paragraph',
                  content: [
                    { type: 'text', text: 'Blocked by ' },
                    mention(alpha.id),
                    { type: 'text', text: ' and ' },
                    mention(uuid(901)),
                  ],
                },
              ],
            },
          },
        },
      } as unknown as OperationAnswer<IssueOutput>);
    // The lookup leaves out what the viewer can't see (SPEC-041 §5).
    const lookup = vi
      .spyOn(window, 'fetch')
      .mockImplementation(() => Promise.resolve(Response.json({ result: { issues: [] } })));
    answer = [FAR];
    await mount();
    await tick(200);
    await focus(row(REMOTE));
    await press(peekKey);
    await tick(200);
    expect(peek()).toContain('Blocked by ENG-1 Login alpha and Inaccessible issue');
    lookup.mockRestore();
  });

  it('stays open when a click on its text takes focus from the row', async () => {
    answer = [FAR];
    await mount();
    await tick(200);
    await focus(row(REMOTE));
    await press(peekKey);
    await tick();
    // A browser focuses the nearest focusable ancestor of what was clicked, else the body.
    const card = document.querySelector('aside[aria-label^="Peek"]');
    const target = card?.closest<HTMLElement>('[tabindex]');
    await act(async () => {
      if (target == null) (document.activeElement as HTMLElement).blur();
      else target.focus();
      await Promise.resolve();
    });
    await tick();
    expect(document.activeElement).not.toBe(row(REMOTE));
    expect(peek()).toContain('Steps from the server');
  });

  it('shows loading, then that it failed', async () => {
    let fail: (() => void) | undefined;
    described = () =>
      new Promise((resolve) => {
        fail = () => resolve({ ok: false, code: 'UNREACHABLE', message: 'x' });
      });
    answer = [FAR];
    await mount();
    await tick(200);
    await focus(row(REMOTE));
    await press(peekKey);
    expect(document.querySelector('aside [aria-busy="true"]')).not.toBeNull();
    fail?.();
    await tick();
    expect(peek()).toContain("Couldn't load the description.");
  });
});

describe('when the server’s list replaces the local one (§3.2 item 3)', () => {
  it('keeps focus on a row that is still listed', async () => {
    answer = [BRAVO, ALPHA];
    await mount();
    await focus(row(bravo.id));
    await tick(200);
    expect(document.activeElement).toBe(row(bravo.id));
  });

  it('sends focus to the query field when the row has gone', async () => {
    answer = [ALPHA];
    await mount();
    await focus(row(bravo.id));
    await tick(200);
    expect(document.activeElement).toBe(field());
  });
});

describe('the selection', () => {
  it('is cleared by a new query and by another tab, and does not come back', async () => {
    answer = [ALPHA, BRAVO];
    await mount();
    await tick(200);
    await click(document.querySelector('[aria-label="Select ENG-1"]'));
    expect(selecting()).toBe(1);
    await type('Logi');
    await tick(200);
    expect(selecting()).toBe(0);
    await click(document.querySelector('[aria-label="Select ENG-1"]'));
    await click(button('Issues'));
    expect(selecting()).toBe(0);
  });

  it('selects every held row with Mod+A and says more are not loaded', async () => {
    answer = [ALPHA, BRAVO, FAR];
    more = true;
    await mount();
    await tick(200);
    await focus(row(alpha.id));
    await press({ key: 'a', code: 'KeyA', metaKey: true });
    expect(selecting()).toBe(2);
    expect(text()).toContain('more not loaded');
  });
});

describe('what Mod+K and the property keys act on', () => {
  it('drops the row once focus has left the results', async () => {
    answer = [ALPHA, BRAVO];
    await mount();
    await tick(200);
    await focus(row(alpha.id));
    expect(targets.current()).toMatchObject({ kind: 'issue', ids: [alpha.id] });
    await focus(field());
    await tick();
    expect(targets.current()).toEqual({ kind: 'global' });
  });

  it('runs the property keys on a held row', async () => {
    answer = [ALPHA, BRAVO];
    await mount();
    await tick(200);
    await focus(row(alpha.id));
    await press({ key: 'i', code: 'KeyI' });
    await tick();
    expect(app.dispatched.map((d) => d.op)).toEqual(['issue.update']);
  });

  it('acts on the row whose checkbox has focus, not the one focused before', async () => {
    answer = [ALPHA, BRAVO];
    await mount();
    await tick(200);
    await focus(row(alpha.id));
    const box = row(bravo.id).closest('li')?.querySelector<HTMLElement>('[role="checkbox"], input');
    if (box == null) throw new Error('no checkbox');
    await focus(box);
    await tick();
    expect(targets.current()).toMatchObject({ kind: 'issue', ids: [bravo.id] });
    await press({ key: 'i', code: 'KeyI' });
    await tick();
    expect(app.dispatched).toMatchObject([{ op: 'issue.update', input: { issue: bravo.id } }]);
  });

  it('says why a key did nothing on a row the device does not hold, and offers no Delete', async () => {
    answer = [FAR];
    await mount();
    await tick(200);
    await focus(row(REMOTE));
    expect(registry.isAvailable('issue:delete')).toBe(false);
    await press({ key: 's', code: 'KeyS' });
    await tick();
    expect(unavailable.mock.lastCall?.[1]).toBe(
      'ENG-77 isn’t on this device, so it can’t be edited here.',
    );
  });
});

describe('filters on both steps (S18)', () => {
  it('sends a linked filter to the server and applies it to the local rows', async () => {
    answer = 'slow';
    const filter = encodeFilterParam({ field: 'priority', op: 'eq', value: 2 });
    await mount(`?q=Login&filter=${filter}`);
    await tick(200);
    expect(asked.at(-1)?.filter).toBeDefined();
    expect(document.querySelectorAll('[data-id]')).toHaveLength(0);
  });

  it('resolves a relative date again every minute, as My issues does', async () => {
    answer = [ALPHA];
    const filter = encodeFilterParam({ field: 'createdAt', op: 'gt', value: '-P30D' });
    await mount(`?q=Login&filter=${filter}`);
    await tick(200);
    const before = JSON.stringify(asked.at(-1)?.filter);
    await tick(61_000);
    expect(JSON.stringify(asked.at(-1)?.filter)).not.toBe(before);
    // The server's rows stay on screen meanwhile.
    expect(document.querySelectorAll('[data-id]')).toHaveLength(1);
  });

  it('opens the filter menu on @ at the start of a word', async () => {
    await mount('');
    await setValue(field(), '@');
    await tick();
    expect(document.querySelector('[role="dialog"], [role="menu"]')).not.toBeNull();
  });
});

describe('offline then reconnect (AC-12)', () => {
  it('shows the local rows under a banner, then runs the server step', async () => {
    answer = [ALPHA];
    await mount();
    await act(async () => {
      app.setOnline(false);
      await Promise.resolve();
    });
    await tick(200);
    expect(text()).toContain('You’re offline. Showing issues on this device.');
    expect(document.querySelectorAll('[data-id]')).toHaveLength(2);
    const before = asked.length;
    await act(async () => {
      app.setOnline(true);
      await Promise.resolve();
    });
    await tick(200);
    expect(asked.length).toBeGreaterThan(before);
    expect(document.querySelectorAll('[data-id]')).toHaveLength(1);
  });
});

describe('a result’s right-click menu (SPEC-022 §3.11)', () => {
  it('is the issue menu, and its commands act on that result', async () => {
    await mount('?q=Login', true);
    await act(async () => {
      row(bravo.id).dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 9, clientY: 9 }),
      );
      await Promise.resolve();
    });
    const assign = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
      item.textContent?.startsWith('Assign to me'),
    );
    await click(assign);
    await tick();
    expect(app.dispatched.filter((call) => call.op === 'issue.update')).toEqual([
      { op: 'issue.update', input: { issue: bravo.id, assignee: 'u-ada' } },
    ]);
  });
});
