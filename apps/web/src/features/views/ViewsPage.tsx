// The Views pages, `/views` and `/team/:key/views` (SPEC-021 §3.4; PLAN-021 S18), from the
// replica: it holds exactly the views this user can see.
import { CustomView, Team } from '@surface/domain/model';
import { EmptyState, ViewIcon } from '@surface/ui';
import { Link } from '@tanstack/react-router';
import { Layers } from 'lucide-react';
import { useCallback, useMemo } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { NotFoundPage } from '../../pages/NotFoundPage.js';
import { PageHeader } from '../../shell/PageHeader.js';
import { FavoriteButton } from '../favorites/FavoriteButton.js';
import styles from '../issues/IssueList.module.css';
import { viewPath } from './team-tab-paths.js';
import { viewListRows, type ViewListRow } from './views-list.js';
import own from './ViewsPage.module.css';

type Row = ViewListRow & { readonly where: string; readonly href: string };
type Read =
  | { readonly state: 'loading' }
  | { readonly state: 'missing' }
  | { readonly state: 'ready'; readonly title: string; readonly rows: readonly Row[] };

export function ViewsPage({ teamKey }: { teamKey?: string }) {
  const app = useApp();
  const stored = useObserved(
    useCallback((): string => {
      const store = app.readyStore;
      if (store === null) return JSON.stringify({ state: 'loading' } satisfies Read);
      let teamId: string | null = null;
      let title = 'Views';
      if (teamKey !== undefined) {
        const team = app.team(teamKey);
        if (team === undefined) return JSON.stringify({ state: 'missing' } satisfies Read);
        teamId = team.id;
        title = `${team.name} views`;
      }
      const views = store.pool.all(CustomView).map((view): Row => {
        const team = view.teamId === null ? undefined : store.pool.get(Team, view.teamId);
        return {
          id: view.id,
          name: view.name,
          icon: view.icon,
          color: view.color,
          scope: view.scope,
          teamId: view.teamId,
          // A project view opens the projects page (SPEC-034 §7).
          href: view.model === 'project' ? `/projects/view/${view.id}` : viewPath(view.id),
          where: view.scope === 'personal' ? 'Personal' : (team?.name ?? 'Workspace'),
        };
      });
      return JSON.stringify({
        state: 'ready',
        title,
        rows: viewListRows(views, teamId),
      } satisfies Read);
    }, [app, teamKey]),
  );
  const read = useMemo(() => JSON.parse(stored) as Read, [stored]);

  if (read.state === 'loading') return null;
  if (read.state === 'missing') return <NotFoundPage />;
  return (
    <>
      <PageHeader
        crumbs={[read.title]}
        title={read.title}
        actions={
          <Link to={teamKey === undefined ? '/views/new' : `/views/new?team=${teamKey}`}>
            New view
          </Link>
        }
      />
      {read.rows.length === 0 ? (
        <div className={styles.empty}>
          <EmptyState
            icon={<Layers />}
            title="No views yet"
            description="Filter a team's issues, then choose Save view."
          />
        </div>
      ) : (
        <ul className={own.list} aria-label={read.title}>
          {read.rows.map((view) => (
            <li key={view.id} className={own.row}>
              <Link to={view.href} className={own.link}>
                {view.icon === null ? (
                  <Layers aria-hidden="true" />
                ) : (
                  <ViewIcon icon={view.icon} color={view.color} />
                )}
                <span className={own.name}>{view.name}</span>
                <span className={own.where}>{view.where}</span>
              </Link>
              <FavoriteButton target={{ view: view.id }} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
