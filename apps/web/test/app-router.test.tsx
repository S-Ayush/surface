// AC-15 through the real route tree: the guards in beforeLoad, the redirects they produce, and
// re-running them when auth changes. A memory history stands in for the browser; nothing renders
// except the public pages, which need no shell.
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AppErrorPage } from '../src/app/AppErrorPage.js';
import { AppModel } from '../src/app/AppModel.js';
import {
  AuthState,
  UnreachableError,
  type AuthClient,
  type Session,
  type StartMemory,
} from '../src/app/auth.js';
import { AppContext } from '../src/app/context.js';
import { createAppRouter, followAuth } from '../src/app/router.js';

const SESSION: Session = { userId: 'u1', workspaceId: 'w1' };

type Fake = Partial<AuthClient> & { signedInAs?: Session; setup?: boolean };

function client({ signedInAs, setup = true, ...rest }: Fake) {
  let current: Session | null = signedInAs ?? null;
  const auth: AuthClient = {
    capabilities: () => Promise.resolve({ setupComplete: setup, smtp: false }),
    session: () => Promise.resolve(current),
    login: () => Promise.resolve({ ok: false, message: 'Not in this test' }),
    logout: () => {
      current = null;
      return Promise.resolve();
    },
    ...rest,
  };
  return auth;
}

const environment = (path: string) => ({
  history: createMemoryHistory({ initialEntries: [path] }),
  origin: 'http://localhost',
  isServer: false,
  scrollRestoration: false,
});

async function open(
  path: string,
  auth: AuthClient,
  Model: typeof AppModel = AppModel,
  memory?: StartMemory,
) {
  // The second look after a 4001 (AuthState.recheck) without a real wait; a remembered session
  // is checked again only when a test lets it.
  const app = new Model(
    new AuthState(auth, {
      wait: () => Promise.resolve(),
      ...(memory === undefined ? {} : { memory, retry: () => new Promise<never>(() => {}) }),
    }),
  );
  const router = createAppRouter(app, environment(path));
  await router.load();
  return { app, router, href: () => router.state.location.href };
}

type AppRouter = ReturnType<typeof createAppRouter>;

/** Resolves once the router has settled on another address than `from` (the test times out otherwise). */
function leaving(router: AppRouter, from: string): Promise<void> {
  return new Promise((resolve) => {
    const stop = router.subscribe('onResolved', () => {
      if (router.state.location.href === from) return;
      stop();
      resolve();
    });
  });
}

describe('AC-15: route guards in the router', () => {
  it('sends a signed-out user to /login with the whole address as `next`', async () => {
    const { href } = await open('/team/ENG?tab=1', client({}));
    expect(href()).toBe('/login?next=%2Fteam%2FENG%3Ftab%3D1');
  });

  it('sends everyone to /setup until setup is complete, and away from it afterwards', async () => {
    expect((await open('/my-issues', client({ setup: false }))).href()).toBe('/setup');
    expect((await open('/login', client({ setup: false }))).href()).toBe('/setup');
    expect((await open('/setup', client({}))).href()).toBe('/login');
  });

  it('after login, the login page sends the user on to a safe `next`', async () => {
    const signedIn = client({ signedInAs: SESSION });
    expect((await open('/login?next=%2Fteam%2FENG', signedIn)).href()).toBe('/team/ENG');
    // Home is `/`, which then waits for the replica to know the user's home view.
    expect((await open('/login?next=%2F%2Fevil.example', signedIn)).href()).toBe('/');
  });

  it('opens `/settings` on its default page, and holds `/` until the home view is known', async () => {
    const signedIn = client({ signedInAs: SESSION });
    // No replica here: the home view (a team, or My issues) is read from it (SPEC-005 §3).
    expect((await open('/', signedIn)).href()).toBe('/');
    expect((await open('/settings', signedIn)).href()).toBe('/settings/account/profile');
    expect((await open('/settings/account', signedIn)).href()).toBe('/settings/account/profile');
  });

  it('sends `/` to the home view once the replica knows it, replacing the entry', async () => {
    // Stands in for a replica whose preferences name team ENG (homePath has its own tests).
    class KnowsHome extends AppModel {
      override home = (): string => '/team/ENG';
    }
    const { router, href } = await open('/', client({ signedInAs: SESSION }), KnowsHome);
    expect(href()).toBe('/team/ENG');
    expect(router.history.length).toBe(1);
  });

  it('sends a user whose session ends to /login, back to the page they were on', async () => {
    let ended = false;
    const { app, router, href } = await open(
      '/team/ENG',
      client({ session: () => Promise.resolve(ended ? null : SESSION) }),
    );
    const stop = followAuth(app, router);
    // A revoked or expired session (SPEC-002 E10, E14): the check finds nobody signed in.
    ended = true;
    void app.auth.recheck();
    await leaving(router, '/team/ENG');
    expect(href()).toBe('/login?next=%2Fteam%2FENG');
    stop();
  });

  it('sends a user who logs out to /login without `next`', async () => {
    const { app, router, href } = await open('/team/ENG', client({ signedInAs: SESSION }));
    const stop = followAuth(app, router);
    await app.auth.logout();
    await leaving(router, '/team/ENG');
    expect(href()).toBe('/login');
    stop();
  });

  it('does not reload the routes when auth first loads', async () => {
    const app = new AppModel(new AuthState(client({ signedInAs: SESSION })));
    const router = createAppRouter(app, environment('/my-issues'));
    const invalidate = vi.spyOn(router, 'invalidate');
    const stop = followAuth(app, router);
    await router.load();
    expect(router.state.location.href).toBe('/my-issues');
    expect(invalidate).not.toHaveBeenCalled();
    stop();
  });

  it('shows the error page, not a redirect, when auth cannot be loaded', async () => {
    const down = client({ capabilities: () => Promise.reject(new Error('ECONNREFUSED')) });
    const { app, router, href } = await open('/my-issues', down);
    expect(href()).toBe('/my-issues');
    expect(router.state.matches.map((match) => match.status)).toContain('error');
    // React's server renderer has no error boundaries, so the page is rendered on its own.
    const html = renderToString(
      <AppContext value={app}>
        <AppErrorPage />
      </AppContext>,
    );
    expect(html).toContain('Surface can&#x27;t reach the server');
    expect(html).not.toContain('ECONNREFUSED');
  });

  it('opens the page in the shell, not the error page, from the session this device remembers', async () => {
    // ADR-0018: the server is away at load, and the replica opens for the last session.
    const away = () => Promise.reject(new UnreachableError());
    const down = client({ capabilities: away, session: away });
    const remembered: StartMemory = {
      read: () => ({ session: SESSION, smtp: false }),
      write: () => undefined,
      clear: () => undefined,
    };
    const { router, href } = await open('/team/ENG', down, AppModel, remembered);
    expect(href()).toBe('/team/ENG');
    expect(router.state.matches.map((match) => match.status)).not.toContain('error');
  });

  it('routes an issue address with any slug, none, or a pending id to the issue page (E27, Q14)', async () => {
    const signedIn = client({ signedInAs: SESSION });
    const pending = '0192f0c1-7e5a-7b3c-9d4e-0000000000b2';
    for (const [path, ref] of [
      ['/issue/ENG-42/old-title', 'ENG-42'],
      ['/issue/ENG-42', 'ENG-42'],
      ['/issue/eng-42/login-page-flickers', 'eng-42'],
      [`/issue/${pending}`, pending],
    ] as const) {
      const { router, href } = await open(path, signedIn);
      // The page replaces the address once the replica resolves it (issue-url.test.ts); without
      // one it stays, and the route is the issue's, not the not-found page.
      expect(href()).toBe(path);
      const leaf = router.state.matches.at(-1);
      expect(leaf?.routeId, path).toMatch(/^\/shell\/issue\/\$ref/);
      expect(leaf?.params, path).toMatchObject({ ref });
    }
    // Signed out, the whole address survives the trip through login.
    expect((await open('/issue/ENG-42/old-title', client({}))).href()).toBe(
      '/login?next=%2Fissue%2FENG-42%2Fold-title',
    );
  });

  it('renders a public page without the shell', async () => {
    const { app, router } = await open('/invite/abc', client({}));
    const html = renderToString(
      <AppContext value={app}>
        <RouterProvider router={router} />
      </AppContext>,
    );
    // The invite page (PLAN-001 S5), registered in features/screens.ts.
    expect(html).toContain('>Join the workspace</h1>');
    expect(html).not.toContain('id="sidebar"');
  });
});

// SPEC-023 §3.9, SPEC-005 §3: a pre-filled link is read as typed. The router rewrites queries
// (repeated keys, `1.0`, big numbers), so the guard and `next` use the history's raw address.
describe('a pre-filled link keeps the address as typed through the guards', () => {
  const ADDRESSES = [
    '/new?title=A&title=B',
    '/new?title=1.0',
    '/new?title=123456789012345678901',
    '/new?title=%22quoted%22&description=%7B%22a%22%3A1%7D',
    '/new?title=a+b%2Bc',
    '/new?title=100%',
    '/new?title=x&__proto__=1',
    '/team/ENG/new?title=1.0&label=a&label=b',
  ];

  it('signed out: the whole raw address goes to login in `next`, in one client-side redirect', async () => {
    for (const address of ADDRESSES) {
      const { href } = await open(address, client({}));
      expect(href(), address).toBe(`/login?next=${encodeURIComponent(address)}`);
    }
  });

  it('signed in: the login page sends the user back to the raw address', async () => {
    const signedIn = client({ signedInAs: SESSION });
    for (const address of ADDRESSES) {
      const { router } = await open(`/login?next=${encodeURIComponent(address)}`, signedIn);
      // The prefill page then replaces itself with the page underneath; the guard let it through.
      expect(router.state.location.pathname, address).toBe(address.split('?')[0]);
      expect(router.history.location.search, address).toBe(`?${address.split('?')[1] ?? ''}`);
    }
  });

  it('signed in: the router history still holds the typed query', async () => {
    const { router } = await open('/new?title=A&title=B&n=1.0', client({ signedInAs: SESSION }));
    expect(router.history.location.search).toBe('?title=A&title=B&n=1.0');
  });
});
