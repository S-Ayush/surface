// A custom view, `/view/:id`, and a new one, `/views/new` (SPEC-021 §3.4; PLAN-021 S18). A team's
// view loads like the team's own tabs; a workspace or personal view shows the viewer's own teams.
// A view the replica doesn't hold, because it isn't there or isn't theirs to see, looks the same.
import { FilterSchema, type Filter } from '@surface/domain';
import { CustomView, Team } from '@surface/domain/model';
import { EmptyState } from '@surface/ui';
import { Link, Navigate, useLocation } from '@tanstack/react-router';
import { Layers } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { IssueListPage } from '../issues/IssueListPage.js';
import { MultiTeamView, TeamNewView } from './MultiTeamView.js';
import type { SavedViewRef } from './saved-view.js';
import styles from '../issues/IssueList.module.css';

export const VIEW_NOT_FOUND = "This view doesn't exist, or you don't have access to it.";
export const VIEW_DELETED = 'This view was deleted.';

function Gone({ title }: { title: string }) {
  return (
    <div className={styles.empty}>
      <EmptyState icon={<Layers />} title={title} action={<Link to="/views">Go to views</Link>} />
    </div>
  );
}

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
        teamId: view.teamId,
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
      teamId: string | null;
      teamKey: string | null;
      filters: unknown;
    };
    const parsed = FilterSchema.safeParse(row.filters);
    const filters: Filter | null = parsed.success ? parsed.data : null;
    return { ...row, filters };
  }, [read]);

  // The view this page last showed, to tell "deleted while open" from "never here" (§7.2).
  const [shown, setShown] = useState<{ id: string; teamId: string | null } | null>(null);
  if (typeof view !== 'string' && shown?.id !== view.id) {
    setShown({ id: view.id, teamId: view.teamId });
  }
  // A team view whose team left the replica too was taken from the viewer, not deleted.
  const teamGone = useObserved(
    useCallback(
      () => shown?.teamId != null && app.readyStore?.pool.get(Team, shown.teamId) === undefined,
      [app, shown],
    ),
  );

  if (view === 'loading') return null;
  if (view === 'missing') {
    return <Gone title={shown?.id === viewId && !teamGone ? VIEW_DELETED : VIEW_NOT_FOUND} />;
  }
  // SPEC-034 E-2: a project view is never drawn as an issue view.
  if (view.model === 'project') {
    return <Navigate to="/projects/view/$id" params={{ id: view.id }} replace />;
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
  if (view.scope !== 'team') return <MultiTeamView key={view.id} saved={saved} />;
  if (view.teamKey === null) return <Gone title={VIEW_NOT_FOUND} />;
  return <IssueListPage teamKey={view.teamKey} view={saved} />;
}

/** `/views/new?team=ENG`: an empty view, saved with Save view. An unknown team is workspace. */
export function NewViewPage() {
  const app = useApp();
  const searchStr = useLocation({ select: (location) => location.searchStr });
  const key = new URLSearchParams(searchStr).get('team');
  const stored = useObserved(
    useCallback((): string => {
      if (app.readyStore === null) return 'loading';
      const team = key === null ? undefined : app.team(key);
      return JSON.stringify(team === undefined ? null : { id: team.id, key: team.key });
    }, [app, key]),
  );
  const team = useMemo(
    () =>
      stored === 'loading' ? undefined : (JSON.parse(stored) as { id: string; key: string } | null),
    [stored],
  );
  if (team === undefined) return null;
  return team === null ? <MultiTeamView saved={null} /> : <TeamNewView key={team.id} team={team} />;
}
