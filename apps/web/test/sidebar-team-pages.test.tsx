/**
 * @vitest-environment jsdom
 */
// PLAN-015 S4 (SPEC-015 §3.3, PLAN-012 S3): an expanded team in the sidebar lists its pages, with
// the team's Archive page (the page `G` `X` opens) after Issues and Home.
import { TooltipProvider } from '@surface/ui';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AppModel } from '../src/app/AppModel.js';
import { AuthState } from '../src/app/auth.js';
import { AppContext } from '../src/app/context.js';
import type { TeamSummary } from '../src/command-menu/model.js';
import { ShortcutProvider } from '../src/shortcuts/ShortcutProvider.js';
import { Notification } from '@surface/domain/model';
import { ShellContext } from '../src/shell/ShellContext.js';
import { ShellStore } from '../src/shell/ShellStore.js';
import { Sidebar } from '../src/shell/Sidebar.js';

const ENG = '0192f0c1-7e5a-7b3c-9d4e-0000000000e1';

/** Only the teams the sidebar lists; no store. */
class TeamsApp extends AppModel {
  readonly #teams: TeamSummary[];
  readonly #cycles: boolean;
  constructor(teams: TeamSummary[], cycles: boolean) {
    const unused = () => Promise.reject(new Error('unused'));
    super(new AuthState({ capabilities: unused, session: unused, login: unused, logout: unused }));
    this.#teams = teams;
    this.#cycles = cycles;
  }
  override teams = (): TeamSummary[] => this.#teams;
  // Only `cyclesEnabled` is read by the sidebar (SPEC-032 §4.1).
  override team = (key: string) =>
    this.#cycles
      ? ({ key, cyclesEnabled: true } as unknown as ReturnType<AppModel['team']>)
      : undefined;
}

async function render(
  shell: ShellStore,
  cycles = false,
  app: AppModel = new TeamsApp([{ id: ENG, key: 'ENG', name: 'Engineering' }], cycles),
): Promise<HTMLElement> {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <Sidebar width={240} autoFocus={false} /> }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
    origin: 'http://localhost',
    isServer: false,
    scrollRestoration: false,
  });
  await router.load();
  const host = document.createElement('div');
  host.innerHTML = renderToString(
    <AppContext value={app}>
      <ShellContext value={shell}>
        <TooltipProvider>
          <ShortcutProvider>
            <RouterProvider router={router} />
          </ShortcutProvider>
        </TooltipProvider>
      </ShellContext>
    </AppContext>,
  );
  return host;
}

describe('the sidebar team pages', () => {
  const pagesOf = (host: HTMLElement) =>
    [...host.querySelectorAll<HTMLAnchorElement>(`#sidebar-team-${ENG} a`)].map((a) => [
      a.textContent,
      a.getAttribute('href'),
    ]);

  it("lists Home, Issues, Projects, Views and the team's Archive page once expanded", async () => {
    const shell = new ShellStore(null);
    shell.toggleTeam(ENG);
    const host = await render(shell);
    expect(pagesOf(host)).toEqual([
      ['Home', '/team/ENG'],
      ['Issues', '/team/ENG/all'],
      ['Projects', '/team/ENG/projects'],
      ['Views', '/team/ENG/views'],
      ['Archive', '/team/ENG/archive'],
    ]);
    const archive = host.querySelector(`#sidebar-team-${ENG} a[href$="/archive"]`);
    expect(archive?.getAttribute('aria-label')).toBe('Engineering archive');
  });

  it('adds the Cycles page, before Archive, only for a team with cycles turned on', async () => {
    const shell = new ShellStore(null);
    shell.toggleTeam(ENG);
    const host = await render(shell, true);
    expect(pagesOf(host).map(([name]) => name)).toEqual([
      'Home',
      'Issues',
      'Cycles',
      'Projects',
      'Views',
      'Archive',
    ]);
    expect(host.querySelector(`#sidebar-team-${ENG} a[href="/team/ENG/cycles"]`)).not.toBeNull();
  });

  it('shows no team pages while the team is collapsed', async () => {
    const host = await render(new ShellStore(null));
    expect(host.querySelector(`#sidebar-team-${ENG}`)).toBeNull();
    expect(host.textContent).not.toContain('Archive');
  });
});

describe('the sidebar on a team page', () => {
  const at = async (path: string, app: AppModel, shell: ShellStore) => {
    const router = createRouter({
      routeTree: createRootRoute({ component: () => <Sidebar width={240} autoFocus={false} /> }),
      history: createMemoryHistory({ initialEntries: [path] }),
      origin: 'http://localhost',
      isServer: false,
      scrollRestoration: false,
    });
    await router.load();
    const host = document.createElement('div');
    host.innerHTML = renderToString(
      <AppContext value={app}>
        <ShellContext value={shell}>
          <TooltipProvider>
            <ShortcutProvider>
              <RouterProvider router={router} />
            </ShortcutProvider>
          </TooltipProvider>
        </ShellContext>
      </AppContext>,
    );
    return host;
  };
  const team = () => new TeamsApp([{ id: ENG, key: 'ENG', name: 'Engineering' }], true);
  const expanded = () => {
    const shell = new ShellStore(null);
    shell.toggleTeam(ENG);
    return shell;
  };

  it('marks only the page as selected, and the team name as the one it is in', async () => {
    for (const path of ['/team/ENG/active', '/team/ENG']) {
      const host = await at(path, team(), expanded());
      const name = [...host.querySelectorAll('a')].find((a) => a.textContent === 'ENGEngineering');
      expect(name?.hasAttribute('data-within'), path).toBe(true);
      expect(name?.hasAttribute('data-open'), path).toBe(true);
    }
    const other = await at('/drafts', team(), expanded());
    expect(other.querySelector('[data-within]')).toBeNull();
  });

  it('links Current and Upcoming to the active cycle and the next one', async () => {
    const app = team();
    const cycles = [
      { teamId: ENG, number: 1, state: 'completed' },
      { teamId: ENG, number: 2, state: 'active' },
      { teamId: ENG, number: 4, state: 'upcoming' },
      { teamId: ENG, number: 3, state: 'upcoming' },
    ];
    Object.defineProperty(app, 'readyStore', { value: { pool: { all: () => cycles } } });
    const host = await at('/', app, expanded());
    const link = (label: string) =>
      host.querySelector(`[aria-label="Engineering ${label} cycle"]`)?.getAttribute('href');
    expect(link('current')).toBe('/team/ENG/cycles/2');
    expect(link('upcoming')).toBe('/team/ENG/cycles/3');
  });

  it('hides a section that was collapsed, and remembers it', async () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
    };
    new ShellStore(storage).toggleSection('teams');
    const host = await at('/', team(), new ShellStore(storage));
    const toggle = [...host.querySelectorAll('button[aria-expanded]')].find(
      (el) => el.textContent === 'Your teams',
    );
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('ul[aria-labelledby="sidebar-teams"]')?.hasAttribute('hidden')).toBe(
      true,
    );
    expect(
      host.querySelector('ul[aria-labelledby="sidebar-workspace"]')?.hasAttribute('hidden'),
    ).toBe(false);
  });
});

// SPEC-040 §7: the number of unread rows, in words for a screen reader.
describe('the sidebar Inbox count', () => {
  const inbox = async (unread: number, read = 0) => {
    const app = new TeamsApp([], false);
    const rows = Array.from({ length: unread + read }, (_, i) => ({
      id: `n${i}`,
      userId: 'u-me',
      issueId: `i${i}`,
      projectId: null,
      documentId: null,
      actorId: null,
      lastEventAt: '2026-01-01T00:00:00.000Z',
      readAt: i < unread ? null : '2026-01-02T00:00:00.000Z',
      snoozedUntil: null,
    }));
    const store = {
      connection: 'online',
      pool: {
        all: (model: unknown) => (model === Notification ? rows : []),
        get: (_: unknown, id: string) => ({ id, teamId: ENG, number: 1, deletedAt: null }),
      },
    };
    Object.defineProperty(app, 'readyStore', { value: store });
    Object.defineProperty(app, 'session', { value: { userId: 'u-me' } });
    const host = await render(new ShellStore(null), false, app);
    return host.querySelector('a[href="/inbox"]');
  };

  it('counts the unread rows only', async () => {
    const link = await inbox(3, 2);
    expect(link?.getAttribute('aria-label')).toBe('Inbox, 3 unread');
    expect(link?.textContent).toBe('Inbox3');
  });

  it('shows 99+ past ninety-nine and no number with nothing unread', async () => {
    expect((await inbox(100))?.textContent).toBe('Inbox99+');
    const none = await inbox(0, 1);
    expect(none?.textContent).toBe('Inbox');
    expect(none?.hasAttribute('aria-label')).toBe(false);
  });
});
