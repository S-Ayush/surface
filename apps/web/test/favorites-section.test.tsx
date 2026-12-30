/**
 * @vitest-environment jsdom
 */
// SPEC-021 §3.7 items 4 and 6 (PLAN-021 S19): a favorite row for an issue that isn't loaded.
import { Favorite } from '@surface/domain/model';
import { OverlayProvider } from '@surface/ui';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppModel } from '../src/app/AppModel.js';
import { AppContext } from '../src/app/context.js';
import { FavoritesSection } from '../src/features/favorites/FavoritesSection.js';
import { ShellContext } from '../src/shell/ShellContext.js';
import { ShellStore } from '../src/shell/ShellStore.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('a favorite issue the replica does not hold, offline', () => {
  it('is a row that is not a link, so it never reads as the current page', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const row = { id: 'f', userId: 'me', target: 'issue', issueId: 'i', teamId: null };
    const app = {
      session: { userId: 'me' },
      readyStore: {
        pool: {
          all: (model: unknown) => (model === Favorite ? [{ ...row, sortOrder: 'a' }] : []),
          get: () => undefined,
        },
      },
    } as unknown as AppModel;
    const router = createRouter({
      routeTree: createRootRoute({ component: FavoritesSection }),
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
          <ShellContext value={new ShellStore(null)}>
            <OverlayProvider>
              <RouterProvider router={router} />
            </OverlayProvider>
          </ShellContext>
        </AppContext>,
      );
      await Promise.resolve();
    });
    expect(host.textContent).toContain('Issue not loaded');
    expect(host.querySelector('a')).toBeNull();
    expect(host.querySelector('[aria-current]')).toBeNull();
    act(() => {
      root.unmount();
    });
  });
});
