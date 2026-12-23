// A custom view, `/view/:id` (SPEC-021 §3.4; PLAN-021 S18). A team's view loads like the team's
// own tabs. Views over several teams need the shared server list (S11b, S12a, S12b).
import { FilterSchema, type Filter } from '@surface/domain';
import { CustomView, Team } from '@surface/domain/model';
import { EmptyState } from '@surface/ui';
import { Navigate } from '@tanstack/react-router';
import { Layers } from 'lucide-react';
import { useCallback, useMemo } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { NotFoundPage } from '../../pages/NotFoundPage.js';
import { IssueListPage } from '../issues/IssueListPage.js';
import type { SavedViewRef } from './saved-view.js';
import styles from '../issues/IssueList.module.css';

export function ViewPage({ viewId }: { viewId: string }) {
  const app = useApp();
  // One string, so only a change to this view or its team's key re-renders the page.
  const read = useObserved(
    useCallback((): string => {
      const store = app.readyStore;
      if (store === null) return 'loading';
      const view = store.pool.get(CustomView, viewId);
      if (view === undefined) return 'missing';
      const team = view.teamId === null ? undefined : store.pool.get(Team, view.teamId);
      return JSON.stringify({
        id: view.id,
        model: view.model,
        name: view.name,
        scope: view.scope,
        ownerId: view.ownerId,
        teamKey: team?.key ?? null,
        filters: view.filters,
      });
    }, [app, viewId]),
  );
  const view = useMemo(() => {
    if (read === 'loading' || read === 'missing') return read;
    const row = JSON.parse(read) as {
      id: string;
      model: string;
      name: string;
      scope: string;
      ownerId: string;
      teamKey: string | null;
      filters: unknown;
    };
    const parsed = FilterSchema.safeParse(row.filters);
    const filters: Filter | null = parsed.success ? parsed.data : null;
    return { ...row, filters };
  }, [read]);

  if (view === 'loading') return null;
  if (view === 'missing') return <NotFoundPage />;
  // SPEC-034 E-2: a project view is never drawn as an issue view.
  if (view.model === 'project') {
    return <Navigate to="/projects/view/$id" params={{ id: view.id }} replace />;
  }
  if (view.scope !== 'team' || view.teamKey === null) {
    return (
      <div className={styles.empty}>
        <EmptyState icon={<Layers />} title="Views over several teams can't be opened yet" />
      </div>
    );
  }
  if (view.filters === null) {
    return (
      <div className={styles.empty}>
        <EmptyState
          icon={<Layers />}
          title="This view's filters can't be read"
          description="Delete the view and create it again."
        />
      </div>
    );
  }
  const saved: SavedViewRef = {
    id: view.id,
    name: view.name,
    ownerId: view.ownerId,
    filters: view.filters,
  };
  return <IssueListPage teamKey={view.teamKey} view={saved} />;
}
