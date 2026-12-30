/**
 * @vitest-environment jsdom
 */
// SPEC-022 §3.11: a row of the Views page and a sidebar favorite have one menu each, the
// registered one, and `Mod+K` on the focused row lists the same commands.
import { DEFAULT_VIEW_STATE } from '@surface/domain';
import { SyncStoreProvider } from '@surface/sync-react';
import { OverlayProvider } from '@surface/ui';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { AppContext } from '../src/app/context.js';
import { CommandMenuProvider } from '../src/command-menu/CommandMenuProvider.js';
import { TargetContext, TargetStore } from '../src/command-menu/context.js';
import { FavoritesSection } from '../src/features/favorites/FavoritesSection.js';
import { ShellContext } from '../src/shell/ShellContext.js';
import { ShellStore } from '../src/shell/ShellStore.js';
import { ShortcutProvider, useCommandRegistry } from '../src/shortcuts/ShortcutProvider.js';
import type { CommandRegistry } from '../src/commands/registry.js';
import { ENG, ME } from './issue-list-fixtures.js';
import { IssueApp, type Mounted } from './issue-list-harness.js';
import { menus, mountWithMenu, rightClick, settle } from './menu-harness.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class NoResize {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver ??= NoResize;
window.scrollTo = () => undefined;
Element.prototype.scrollIntoView = () => undefined;

let unmount: (() => unknown) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
  localStorage.clear();
  document.body.replaceChildren();
});

const labels = () =>
  [...(menus()[0]?.querySelectorAll('[role="menuitem"] [class*="label"]') ?? [])].map(
    (l) => l.textContent,
  );
const roots = () => document.querySelectorAll('[role="menu"]').length;
const options = () =>
  [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent ?? '');

const view = {
  id: 'view-quiet',
  model: 'issue',
  name: 'Quiet',
  description: '',
  icon: null,
  color: null,
  scope: 'team',
  teamId: ENG,
  ownerId: ME,
  creatorId: ME,
  filters: { and: [{ field: 'priority', op: 'in', value: [1] }] },
  display: DEFAULT_VIEW_STATE,
};

const VIEW_MENU = [
  'Edit view…',
  'Duplicate view…',
  'Copy view URL',
  'Add to favorites',
  'Set display as default for everyone',
  'Delete view…',
];

async function viewsPage() {
  const app = new IssueApp([]);
  app.setViews([view]);
  const mounted: Mounted = await mountWithMenu(app, '/views');
  unmount = () => mounted.unmount();
  await settle();
  const link = [...document.querySelectorAll<HTMLElement>('[data-view-row]')].find((a) =>
    a.textContent?.includes('Quiet'),
  );
  if (link === undefined) throw new Error('No view row');
  return { app, mounted, link };
}

describe('a row of the Views page', () => {
  it('has one menu, with every command of the view', async () => {
    const { link } = await viewsPage();
    await rightClick(link);
    expect(roots()).toBe(1);
    expect(labels()).toEqual(VIEW_MENU);
  });

  it('opens that menu from its button', async () => {
    await viewsPage();
    await settle(() =>
      document.querySelector<HTMLElement>('button[aria-label="Actions for Quiet"]')?.click(),
    );
    expect(roots()).toBe(1);
    expect(labels()).toEqual(VIEW_MENU);
  });

  it('lists them in Mod+K while the row has focus', async () => {
    const { mounted, link } = await viewsPage();
    await settle(() => link.focus());
    await settle(() => mounted.commands().invoke('ui:command-menu'));
    for (const label of VIEW_MENU) {
      expect(options().some((o) => o.includes(label))).toBe(true);
    }
  });
});

/** The sidebar's favorites with the command menu over them. */
async function sidebar() {
  const app = new IssueApp([]);
  app.favorites.push({
    id: 'fav-1',
    userId: ME,
    target: 'team',
    teamId: ENG,
    sortOrder: 'a',
  });
  let commands: CommandRegistry | undefined;
  function Probe() {
    commands = useCommandRegistry();
    return null;
  }
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <CommandMenuProvider
          actor={app.actor}
          store={app.store}
          teams={() => []}
          navigate={() => undefined}
        >
          <FavoritesSection />
          <Probe />
        </CommandMenuProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
    origin: 'http://localhost',
    isServer: false,
    scrollRestoration: false,
  });
  await router.load();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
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
      </AppContext>,
    );
    await Promise.resolve();
  });
  unmount = () =>
    act(() => {
      root.unmount();
    });
  const link = host.querySelector<HTMLElement>('li a');
  if (link === null) throw new Error('No favorite');
  return { app, link, commands: () => commands as CommandRegistry };
}

describe('a sidebar favorite', () => {
  it('has one menu, the registered one, on its link too', async () => {
    const { link } = await sidebar();
    await rightClick(link);
    expect(roots()).toBe(1);
    expect(menus()[0]?.hasAttribute('data-point-menu')).toBe(true);
    expect(labels()).toEqual(['Copy URL', 'Remove favorite']);
  });

  it('lists them in Mod+K while the row has focus', async () => {
    const { link, commands } = await sidebar();
    await settle(() => link.focus());
    await settle(() => commands().invoke('ui:command-menu'));
    for (const label of ['Copy URL', 'Remove favorite']) {
      expect(options().some((o) => o.includes(label))).toBe(true);
    }
  });
});
