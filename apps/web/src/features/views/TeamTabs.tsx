// The tab strip of a team's Issues page (SPEC-021 §3.1; PLAN-021 S16, S18): the three built-in
// tabs, then the team's saved views by name. Each is its own address.
import type { BuiltInTab } from '@surface/domain';
import { CustomView } from '@surface/domain/model';
import { Link } from '@tanstack/react-router';
import { useCallback, useMemo, type ReactNode } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { rowTargetProps, teamTabId } from '../context-menu/row-commands.js';
import { teamTabPath, viewPath } from './team-tab-paths.js';
import styles from '../issues/IssueList.module.css';

const TABS: readonly { readonly tab: BuiltInTab; readonly label: string }[] = [
  { tab: 'active', label: 'Active' },
  { tab: 'backlog', label: 'Backlog' },
  { tab: 'all', label: 'All issues' },
];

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
          .map((view) => ({ id: view.id, name: view.name }))
          .sort((a, b) => a.name.localeCompare(b.name, 'en') || (a.id < b.id ? -1 : 1)),
      );
    }, [app, teamId]),
  );
  const views = useMemo(() => JSON.parse(stored) as { id: string; name: string }[], [stored]);
  return (
    <div className={styles.toolbar}>
      <nav aria-label="Issue views" className={styles.tabs}>
        {TABS.map(({ tab: value, label }) => (
          <Link
            key={value}
            to={teamTabPath(teamKey, value)}
            activeOptions={{ exact: true }}
            className={styles.tab}
            aria-current={viewId === null && value === tab ? 'page' : undefined}
            {...rowTargetProps('teamTab', teamTabId(teamId, value))}
          >
            {label}
          </Link>
        ))}
        {views.map((view) => (
          <Link
            key={view.id}
            to={viewPath(view.id)}
            activeOptions={{ exact: true }}
            className={styles.tab}
            aria-current={view.id === viewId ? 'page' : undefined}
            {...rowTargetProps('view', view.id)}
          >
            {view.name}
          </Link>
        ))}
      </nav>
      {actions !== undefined && <div className={styles.toolbarActions}>{actions}</div>}
    </div>
  );
}
