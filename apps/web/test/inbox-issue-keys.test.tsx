// @vitest-environment jsdom
// SPEC-040 §7 (PLAN-040 S6): the Inbox's list and the real issue page side by side. Each key runs
// one command, in one of the two panes: the page's five keys act on the open issue, and the list's
// keys stay the list's.
import { EMPTY_DOC } from '@surface/domain';
import { Notification } from '@surface/domain/model';
import { OverlayProvider, PlatformProvider, TooltipProvider } from '@surface/ui';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { observable } from 'mobx';
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { TargetContext, TargetStore } from '../src/command-menu/context.js';
import type { CommandRegistry } from '../src/commands/registry.js';
import { InboxHost } from '../src/features/inbox/InboxHost.js';
import { InboxPage } from '../src/features/inbox/InboxPage.js';
import { ShellContext } from '../src/shell/ShellContext.js';
import { ShellStore } from '../src/shell/ShellStore.js';
import { ShortcutProvider, useCommandRegistry } from '../src/shortcuts/ShortcutProvider.js';
import { countFilePicker, linkDialog } from './attachments-page.js';
import { NO_CONTENT } from './content-stub.js';
import {
  AppProviders,
  FakeApp,
  ISSUE_A,
  ISSUE_B,
  TEAM,
  installDomShims,
  issueRow,
} from './issue-fixtures.js';

vi.mock('../src/features/comments/editor-host.js', () => import('./comment-editor-fake.js'));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeAll(installDomShims);

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
  vi.restoreAllMocks();
});

const note = (id: string, issueId: string, minute: number) => ({
  id,
  userId: 'u-ada',
  issueId,
  projectId: null,
  documentId: null,
  type: 'commented',
  actorId: null,
  commentId: null,
  entries: [],
  eventCount: 1,
  lastEventAt: `2026-12-30T10:${String(minute)}:00.000Z`,
  readAt: '2026-12-30T11:00:00.000Z',
  snoozedUntil: null,
});

const at = '2026-12-01T00:00:00.000Z';
/** Its identity is kept, as the store's is: the page watches it for changes. */
const contents = new Map<string, object>();
const contentOf = (issueId: string) => {
  const held =
    contents.get(issueId) ??
    Object.freeze({
      IssueContent: [
        {
          id: issueId,
          issueId,
          teamId: TEAM,
          description: EMPTY_DOC,
          version: 1,
          createdAt: at,
          updatedAt: at,
        },
      ],
    });
  contents.set(issueId, held);
  return held;
};

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

async function mount() {
  const app = new FakeApp({
    issues: [issueRow(ISSUE_A, 41), issueRow(ISSUE_B, 42)],
    content: { ...NO_CONTENT, state: () => 'ready', rows: (id: string) => contentOf(id) },
    rows: [[Notification, observable.array([note('n1', ISSUE_A, 30), note('n2', ISSUE_B, 20)])]],
  });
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
    parseSearch: (query) => ({ raw: query.replace(/^\?/, '') }),
    stringifySearch: (search) => {
      const raw: unknown = search['raw'];
      return typeof raw === 'string' && raw !== '' ? `?${raw}` : '';
    },
    history: createMemoryHistory({ initialEntries: ['/inbox?n=n1'] }),
    origin: 'http://localhost',
    isServer: false,
    scrollRestoration: false,
  });
  await router.load();
  const holder: { registry?: CommandRegistry } = {};
  function Probe() {
    const registry = useCommandRegistry();
    useEffect(() => {
      holder.registry = registry;
    }, [registry]);
    return null;
  }
  const host = document.createElement('div');
  document.body.append(host);
  const mounted = createRoot(host);
  await act(async () => {
    mounted.render(
      <PlatformProvider platform="mac">
        <AppProviders app={app}>
          <ShellContext value={new ShellStore(null)}>
            <OverlayProvider>
              <TargetContext value={new TargetStore()}>
                <ShortcutProvider>
                  <Probe />
                  <TooltipProvider>
                    <RouterProvider router={router} />
                  </TooltipProvider>
                </ShortcutProvider>
              </TargetContext>
            </OverlayProvider>
          </ShellContext>
        </AppProviders>
      </PlatformProvider>,
    );
    await Promise.resolve();
  });
  await settle();
  unmount = async () => {
    await act(async () => {
      mounted.unmount();
      await Promise.resolve();
    });
    host.remove();
  };
  const registry = holder.registry;
  if (registry === undefined) throw new Error('no registry');
  const run = vi.spyOn(registry, 'run');
  /** The commands a key press ran. */
  const press = async (key: string, init: KeyboardEventInit) => {
    run.mockClear();
    await act(async () => {
      (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    return run.mock.calls.flatMap(([id], i) => (run.mock.results[i]?.value === true ? [id] : []));
  };
  const focusRow = () =>
    act(async () => {
      host.querySelector<HTMLElement>('[data-inbox-row="n1"]')?.focus();
      await Promise.resolve();
    });
  return { host, router, press, focusRow };
}

const PAGE_KEYS = [
  ['Mod+Enter', 'Enter', { code: 'Enter', metaKey: true }, 'issue-page:save-description'],
  ['Ctrl+M', 'm', { code: 'KeyM', ctrlKey: true }, 'issue-page:comment'],
  [
    'Ctrl+Shift+I',
    'I',
    { code: 'KeyI', ctrlKey: true, shiftKey: true },
    'issue-page:focus-description',
  ],
  ['Mod+Shift+U', 'U', { code: 'KeyU', metaKey: true, shiftKey: true }, 'issue-page:attach-file'],
  ['Ctrl+L', 'l', { code: 'KeyL', ctrlKey: true }, 'issue-page:link-url'],
  ['Shift+S', 'S', { code: 'KeyS', shiftKey: true }, 'issue:subscribe'],
] as const;

describe('the issue page beside the Inbox list', () => {
  it.each(PAGE_KEYS)('runs %s once, on the open issue', async (_, key, init, command) => {
    const page = await mount();
    await page.focusRow();
    expect(await page.press(key, init)).toEqual([command]);
    expect(page.router.state.location.href).toBe('/inbox?n=n1');
  });

  it('opens one file picker and one link form', async () => {
    const picker = countFilePicker();
    const page = await mount();
    await page.focusRow();
    await page.press('U', { code: 'KeyU', metaKey: true, shiftKey: true });
    expect(picker.opened()).toBe(1);
    await page.press('l', { code: 'KeyL', ctrlKey: true });
    expect(
      [...document.querySelectorAll('[role="dialog"]')].filter((d) =>
        d.textContent?.includes('Link any URL to issue'),
      ),
    ).toHaveLength(1);
    expect(linkDialog()).toBeDefined();
  });

  it.each([
    ['J', 'j', { code: 'KeyJ' }, 'inbox:next'],
    ['U', 'u', { code: 'KeyU' }, 'inbox:toggle-read'],
    ['Backspace', 'Backspace', { code: 'Backspace' }, 'inbox:delete'],
  ] as const)('leaves %s to the list', async (_, key, init, command) => {
    const page = await mount();
    await page.focusRow();
    expect(await page.press(key, init)).toEqual([command]);
  });
});
