// The sidebar (SPEC-005 §7, M0): workspace and avatar menu, search, My issues, the user's teams
// (live, expandable to their pages) with "Browse teams", and Settings. PLAN-012 S5 adds Drafts and
// the New issue button. PLAN-015 S4 adds each team's Archive page (SPEC-015 §3.3; `G` `X`).
import { Cycle } from '@surface/domain/model';
import { IconButton, Menu, SurfaceMark, Tooltip } from '@surface/ui';
import { Link, useLocation, useNavigate } from '@tanstack/react-router';
import {
  Archive,
  ChevronDown,
  ChevronRight,
  CircleDot,
  FilePen,
  FolderKanban,
  House,
  Inbox,
  IterationCw,
  Layers,
  Plus,
  Search,
  Settings,
  SquarePen,
  Users,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useApp, useObserved } from '../app/context.js';
import { COMMANDS, type CommandId } from '../commands/catalog.js';
import { useUnreadCount } from '../features/inbox/use-inbox.js';
import { FavoritesSection } from '../features/favorites/FavoritesSection.js';
import { TeamRow } from '../features/teams/TeamRow.js';
import { useCommandRegistry } from '../shortcuts/ShortcutProvider.js';
import { AvatarMenu } from './AvatarMenu.js';
import { useShell } from './ShellContext.js';
import styles from './Shell.module.css';

export function Sidebar({ width, autoFocus }: { width: number; autoFocus: boolean }) {
  const app = useApp();
  const shell = useShell();
  const within = useLocation({
    select: (location) => /^\/team\/([^/]+)/.exec(location.pathname)?.[1]?.toUpperCase(),
  });
  const { workspace, logo, online, teams, expanded, withCycles, cycles, sections } = useObserved(
    useCallback(() => {
      const teams = app.sidebarTeams();
      const rows = app.readyStore?.pool.all(Cycle) ?? [];
      return {
        sections: {
          workspace: shell.sectionExpanded('workspace'),
          teams: shell.sectionExpanded('teams'),
        },
        // The sidebar's "Current" and "Upcoming" links: the active cycle and the next one.
        cycles: Object.fromEntries(
          teams.map((team) => {
            const own = rows
              .filter((cycle) => cycle.teamId === team.id)
              .sort((a, b) => a.number - b.number);
            return [
              team.id,
              {
                current: own.find((cycle) => cycle.state === 'active')?.number,
                upcoming: own.find((cycle) => cycle.state === 'upcoming')?.number,
              },
            ];
          }),
        ),
        workspace: app.workspaceName(),
        logo: app.workspaceLogoSrc(),
        online: app.online(),
        teams,
        expanded: teams.filter((team) => shell.isExpanded(team.id)).map((team) => team.id),
        // SPEC-032 §4.1: a team without cycles has no Cycles page to link to.
        withCycles: teams
          .filter((team) => app.team(team.key)?.cyclesEnabled === true)
          .map((team) => team.id),
      };
    }, [app, shell]),
  );
  // The drawer opens with focus inside it, on the first link.
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (autoFocus) ref.current?.querySelector<HTMLElement>('a, button')?.focus();
  }, [autoFocus]);

  return (
    <nav
      id="sidebar"
      ref={ref}
      aria-label="Sidebar"
      className={styles.sidebar}
      style={{ width }}
      // Following a link closes the drawer, even to the page already open (no navigation then,
      // so the shell's focus move doesn't run): focus goes to <main> first, as after navigating.
      onClickCapture={(event) => {
        if (!shell.drawerOpen) return;
        if (!(event.target instanceof Element) || event.target.closest('a') === null) return;
        document.getElementById('main')?.focus({ preventScroll: true });
        shell.closeDrawer();
      }}
    >
      <div className={styles.workspace}>
        <WorkspaceMenu
          name={workspace}
          // A reconnect remounts it, so a logo that failed offline loads again.
          logo={<WorkspaceLogo key={online ? 'online' : 'offline'} src={logo} />}
        />
        <SearchButton />
        <NewIssueButton />
      </div>
      <ul className={styles.nav}>
        <li>
          <InboxItem />
        </li>
        <li>
          <Link to="/my-issues" className={styles.item}>
            <CircleDot aria-hidden="true" />
            My issues
          </Link>
        </li>
        <li>
          <Link to="/drafts" className={styles.item}>
            <FilePen aria-hidden="true" />
            Drafts
          </Link>
        </li>
      </ul>
      <SectionHeader
        id="sidebar-workspace"
        label="Workspace"
        open={sections.workspace}
        onToggle={() => {
          shell.toggleSection('workspace');
        }}
      />
      <ul className={styles.nav} aria-labelledby="sidebar-workspace" hidden={!sections.workspace}>
        <li>
          <Link to="/projects" className={styles.item}>
            <FolderKanban aria-hidden="true" />
            Projects
          </Link>
        </li>
        <li>
          <Link to="/views" className={styles.item}>
            <Layers aria-hidden="true" />
            Views
          </Link>
        </li>
      </ul>
      <FavoritesSection />
      <SectionHeader
        id="sidebar-teams"
        label="Your teams"
        open={sections.teams}
        onToggle={() => {
          shell.toggleSection('teams');
        }}
        action={<CreateTeamButton />}
      />
      <ul className={styles.nav} aria-labelledby="sidebar-teams" hidden={!sections.teams}>
        {teams.map((team) => {
          const open = expanded.includes(team.id);
          const pagesId = `sidebar-team-${team.id}`;
          return (
            <li key={team.id}>
              <TeamRow teamId={team.id} teamIds={teams.map((other) => other.id)}>
                <Link
                  to="/team/$key"
                  params={{ key: team.key }}
                  className={styles.item}
                  activeOptions={{ exact: true }}
                  data-within={within === team.key.toUpperCase() ? '' : undefined}
                  data-open={open ? '' : undefined}
                >
                  <span className={styles.key}>{team.key}</span>
                  {team.name}
                </Link>
                <button
                  type="button"
                  className={styles.disclosure}
                  aria-expanded={open}
                  aria-controls={pagesId}
                  aria-label={`${team.name} pages`}
                  onClick={() => {
                    shell.toggleTeam(team.id);
                  }}
                >
                  <ChevronRight aria-hidden="true" />
                </button>
              </TeamRow>
              {open && (
                <ul id={pagesId} className={styles.pages}>
                  <li>
                    <Link
                      to="/team/$key"
                      params={{ key: team.key }}
                      className={styles.item}
                      activeOptions={{ exact: true }}
                      aria-label={`${team.name} home`}
                    >
                      <House aria-hidden="true" />
                      Home
                    </Link>
                  </li>
                  <li>
                    <TeamIssuesLink teamKey={team.key} name={team.name} />
                  </li>
                  {withCycles.includes(team.id) && (
                    <li>
                      <Link
                        to="/team/$key/cycles"
                        params={{ key: team.key }}
                        className={styles.item}
                        activeOptions={{ exact: true }}
                        aria-label={`${team.name} cycles`}
                      >
                        <IterationCw aria-hidden="true" />
                        Cycles
                      </Link>
                      <ul className={styles.pages}>
                        {(
                          [
                            ['Current', cycles[team.id]?.current],
                            ['Upcoming', cycles[team.id]?.upcoming],
                          ] as const
                        ).map(([label, number]) =>
                          number === undefined ? null : (
                            <li key={label}>
                              <Link
                                to="/team/$key/cycles/$number"
                                params={{ key: team.key, number: String(number) }}
                                className={styles.item}
                                aria-label={`${team.name} ${label.toLowerCase()} cycle`}
                              >
                                {label}
                              </Link>
                            </li>
                          ),
                        )}
                      </ul>
                    </li>
                  )}
                  <li>
                    <Link
                      to="/team/$key/projects"
                      params={{ key: team.key }}
                      className={styles.item}
                      aria-label={`${team.name} projects`}
                    >
                      <FolderKanban aria-hidden="true" />
                      Projects
                    </Link>
                  </li>
                  <li>
                    <Link
                      to="/team/$key/views"
                      params={{ key: team.key }}
                      className={styles.item}
                      aria-label={`${team.name} views`}
                    >
                      <Layers aria-hidden="true" />
                      Views
                    </Link>
                  </li>
                  <li>
                    <Link
                      to="/team/$key/archive"
                      params={{ key: team.key }}
                      className={styles.item}
                      aria-label={`${team.name} archive`}
                    >
                      <Archive aria-hidden="true" />
                      Archive
                    </Link>
                  </li>
                </ul>
              )}
            </li>
          );
        })}
        <li>
          <Link to="/settings/teams" className={styles.item}>
            <Users aria-hidden="true" />
            Browse teams
          </Link>
        </li>
      </ul>
      <div className={`${styles.footer} ${styles.bottom}`}>
        <Link to="/settings" className={styles.item}>
          <Settings aria-hidden="true" />
          Settings
        </Link>
        <AvatarMenu />
      </div>
    </nav>
  );
}

/** The search page's command (SPEC-023 §3.2), once a feature registers it. */
const SEARCH_PAGE: string = 'nav:search';
const isCommandId = (id: string): id is CommandId => id in COMMANDS;

/** Opens the Search page; until that command exists, the command menu. */
function SearchButton() {
  const commands = useCommandRegistry();
  const page = useObserved(
    useCallback(() => isCommandId(SEARCH_PAGE) && commands.isAvailable(SEARCH_PAGE), [commands]),
  );
  return (
    <Tooltip content="Search" shortcut={page ? '/' : 'Mod+K'}>
      <IconButton
        aria-label="Search"
        size="sm"
        icon={<Search />}
        onClick={() => {
          commands.run(page && isCommandId(SEARCH_PAGE) ? SEARCH_PAGE : 'ui:command-menu');
        }}
      />
    </Tooltip>
  );
}

/** The workspace name and its menu, as in Linear; the account menu is at the sidebar's foot. */
function WorkspaceMenu({ name, logo }: { name: string; logo: ReactNode }) {
  const navigate = useNavigate();
  const go = (href: string) => () => {
    void navigate({ href });
  };
  return (
    <Menu
      align="start"
      trigger={
        <button type="button" className={styles.workspaceTitle}>
          {logo}
          <span className={styles.workspaceName}>{name}</span>
          <ChevronDown aria-hidden="true" className={styles.caret} />
        </button>
      }
      items={[
        { type: 'item', label: 'Settings', onSelect: go('/settings') },
        { type: 'item', label: 'Members', onSelect: go('/settings/members') },
        { type: 'item', label: 'Teams', onSelect: go('/settings/teams') },
        { type: 'item', label: 'Labels', onSelect: go('/settings/labels') },
      ]}
    />
  );
}

/** A collapsible section label with its caret after it. */
function SectionHeader({
  id,
  label,
  open,
  onToggle,
  action,
}: {
  id: string;
  label: string;
  open: boolean;
  onToggle: () => void;
  action?: ReactNode;
}) {
  const Caret = open ? ChevronDown : ChevronRight;
  return (
    <div className={styles.sectionRow}>
      <h2 className={styles.section}>
        <button
          type="button"
          className={styles.sectionToggle}
          aria-expanded={open}
          onClick={onToggle}
        >
          <span id={id}>{label}</span>
          <Caret aria-hidden="true" className={styles.caret} />
        </button>
      </h2>
      {action}
    </div>
  );
}

/** **New issue** (SPEC-012 §3.1 item 1): opens the composer, like `C`. */
function NewIssueButton() {
  const commands = useCommandRegistry();
  const available = useObserved(
    useCallback(() => commands.isAvailable('issue:create'), [commands]),
  );
  if (!available) return null;
  return (
    <IconButton
      aria-label="New issue"
      size="sm"
      icon={<SquarePen />}
      onClick={() => {
        commands.run('issue:create');
      }}
    />
  );
}

/** The "+" next to Your teams (SPEC-001 §3.7): runs Create team, once a feature implements it. */
export function CreateTeamButton() {
  const commands = useCommandRegistry();
  const available = useObserved(
    useCallback(() => commands.isAvailable('form:create-team'), [commands]),
  );
  if (!available) return null;
  return (
    <IconButton
      aria-label="Create team"
      size="sm"
      icon={<Plus />}
      onClick={() => {
        commands.run('form:create-team');
      }}
    />
  );
}

/**
 * The logo before the workspace name (SPEC-005 §7), decorative since the name follows. The Surface
 * mark stands in when there is no logo or it can't load (offline, where the worker doesn't keep
 * /files/, or the server can't send it), rather than a broken image (brand.md B-3).
 */
function WorkspaceLogo({ src }: { readonly src: string | undefined }) {
  const [failed, setFailed] = useState<string>();
  // Brand.md B-3: the workspace's own logo comes first; the Surface mark stands in for it.
  if (src === undefined || src === failed) {
    return <SurfaceMark className={styles.workspaceLogo} />;
  }
  return (
    <img
      className={styles.workspaceLogo}
      src={src}
      alt=""
      onError={() => {
        setFailed(src);
      }}
    />
  );
}

// One entry for the three tabs, current on each of them (SPEC-021 §3.1).
function TeamIssuesLink({ teamKey, name }: { teamKey: string; name: string }) {
  const onTab = useLocation({
    select: (location) => {
      const match = /^\/team\/([^/]+)\/(?:all|active|backlog)\/?$/.exec(location.pathname);
      return match?.[1]?.toUpperCase() === teamKey.toUpperCase();
    },
  });
  return (
    <Link
      to="/team/$key/all"
      params={{ key: teamKey }}
      className={styles.item}
      aria-label={`${name} issues`}
      {...(onTab ? { 'aria-current': 'page' as const, 'data-status': 'active' } : {})}
    >
      <CircleDot aria-hidden="true" />
      Issues
    </Link>
  );
}

/** SPEC-040 §7: the first item, with the unread rows (99+ at most). */
function InboxItem() {
  const unread = useUnreadCount();
  const count = unread > 99 ? '99+' : String(unread);
  return (
    <Link
      to="/inbox"
      className={styles.item}
      {...(unread === 0 ? {} : { 'aria-label': `Inbox, ${count} unread` })}
    >
      <Inbox aria-hidden="true" />
      Inbox
      {unread > 0 && (
        <span className={styles.count} aria-hidden="true">
          {count}
        </span>
      )}
    </Link>
  );
}
