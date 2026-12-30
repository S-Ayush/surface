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

async function render(shell: ShellStore, cycles = false): Promise<HTMLElement> {
  const app = new TeamsApp([{ id: ENG, key: 'ENG', name: 'Engineering' }], cycles);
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
