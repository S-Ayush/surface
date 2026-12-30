// The tab strip of a team's Issues page (SPEC-021 §3.1; PLAN-021 S16, S18): the three built-in
// tabs, then the team's saved views by name. Each is its own address.
import type { BuiltInTab } from '@surface/domain';
import { CustomView } from '@surface/domain/model';
import { useSyncStore } from '@surface/sync-react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useCallback, useMemo, type ReactNode } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { teamTabId, useRowTarget } from '../context-menu/row-commands.js';
import { teamTabPath, viewPath } from './team-tab-paths.js';
import { useViewMenu } from './useViewMenu.js';
import { useStoredViewState } from './use-tab-view-state.js';
import { viewStateSenderFor } from './view-state-sender.js';
import styles from '../issues/IssueList.module.css';

const TABS: readonly { readonly tab: BuiltInTab; readonly label: string }[] = [
  { tab: 'active', label: 'Active' },
  { tab: 'backlog', label: 'Backlog' },
  { tab: 'all', label: 'All issues' },
];

/** A built-in tab, with its own display commands in its menu (SPEC-022 §3.11). */
function TeamTab({
  teamId,
  teamKey,
  tab,
  label,
  current,
}: {
  teamId: string;
  teamKey: string;
  tab: BuiltInTab;
  label: string;
  current: boolean;
}) {
  const store = useSyncStore();
  const target = { team: teamId, tab };
  const { state, personal } = useStoredViewState(target);
  const menu = useRowTarget(
    'teamTab',
    label,
    [
      {
        id: 'teamTab:set-default',
        title: 'Set display as default for everyone',
        run: () => {
          void viewStateSenderFor(store).setViewStateDefault(target, state);
        },
      },
      ...(personal
        ? [
            {
              id: 'teamTab:reset-display',
              title: 'Reset display to default',
              run: () => {
                void viewStateSenderFor(store).resetViewState(target);
              },
            },
          ]
        : []),
    ],
    teamTabId(teamId, tab),
  );
  return (
    <Link
      to={teamTabPath(teamKey, tab)}
      activeOptions={{ exact: true }}
      className={styles.tab}
      aria-current={current ? 'page' : undefined}
      {...menu}
    >
      {label}
    </Link>
  );
}

interface SavedTabView {
  readonly id: string;
  readonly name: string;
  readonly ownerId: string;
}

/** A saved view's tab: the view's commands (SPEC-022 §3.11), with the dialogs they open. */
function ViewTab({
  view,
  teamId,
  teamKey,
  current,
}: {
  view: SavedTabView;
  teamId: string;
  teamKey: string;
  current: boolean;
}) {
  const navigate = useNavigate();
  const { menu, dialogs } = useViewMenu(
    { ...view, scope: 'team', teamId, teamKey, project: false },
    () => {
      if (current) void navigate({ href: teamTabPath(teamKey, 'all'), replace: true });
    },
  );
  return (
    <>
      <Link
        to={viewPath(view.id)}
        activeOptions={{ exact: true }}
        className={styles.tab}
        aria-current={current ? 'page' : undefined}
        {...menu}
      >
        {view.name}
      </Link>
      {dialogs}
    </>
  );
}

export function TeamTabs({
  teamId,
  teamKey,
  tab,
  viewId,
  actions,
}: {
  teamId: string;
  teamKey: string;
  tab: BuiltInTab;
  /** The open saved view, which is then the current tab. */
  viewId: string | null;
  /** Filter and Display, at the right of the row. */
  actions?: ReactNode;
}) {
  const app = useApp();
  const stored = useObserved(
    useCallback((): string => {
      const store = app.readyStore;
      if (store === null) return '[]';
      return JSON.stringify(
        store.pool
          .all(CustomView)
          .filter((view) => view.scope === 'team' && view.teamId === teamId)
          .map((view) => ({ id: view.id, name: view.name, ownerId: view.ownerId }))
          .sort((a, b) => a.name.localeCompare(b.name, 'en') || (a.id < b.id ? -1 : 1)),
      );
    }, [app, teamId]),
  );
  const views = useMemo(() => JSON.parse(stored) as SavedTabView[], [stored]);
  return (
    <div className={styles.toolbar}>
      <nav aria-label="Issue views" className={styles.tabs}>
        {TABS.map(({ tab: value, label }) => (
          <TeamTab
            key={value}
            teamId={teamId}
            teamKey={teamKey}
            tab={value}
            label={label}
            current={viewId === null && value === tab}
          />
        ))}
        {views.map((view) => (
          <ViewTab
            key={view.id}
            view={view}
            teamId={teamId}
            teamKey={teamKey}
            current={view.id === viewId}
          />
        ))}
      </nav>
      {actions !== undefined && <div className={styles.toolbarActions}>{actions}</div>}
    </div>
  );
}
