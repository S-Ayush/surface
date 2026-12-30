// The workspace and team projects pages (SPEC-034 §3, §7): every visible project from the
// replica, filtered, grouped and ordered by `projectView` (the domain's pure pipeline), so the
// list works offline. A table as in Linear; J / K move between rows and Enter opens one.
import {
  DEFAULT_PROJECT_VIEW_STATE,
  FilterSchema,
  readProjectViewState,
  projectView,
  uuidv7,
  type Filter,
  type ProjectViewState,
} from '@surface/domain';
import { CustomView, Team, User } from '@surface/domain/model';
import { canonicalJson, viewCreate, viewDelete, viewUpdate } from '@surface/operations';
import { Button, EmptyState, IconButton, Menu } from '@surface/ui';
import { useNavigate } from '@tanstack/react-router';
import { FolderKanban, MoreHorizontal, Plus } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { NotFoundPage } from '../../pages/NotFoundPage.js';
import { PageHeader } from '../../shell/PageHeader.js';
import { useCommand } from '../../shortcuts/ShortcutProvider.js';
import { FavoriteButton } from '../favorites/FavoriteButton.js';
import { submitMutation, toastIfFailed } from '../teams/submit.js';
import {
  MATCH_ALL,
  NO_CONDITIONS,
  both,
  fromFilter,
  toFilter,
  type Conditions,
} from './project-conditions.js';
import { readProjectList, type ProjectListData } from './project-rows.js';
import { onNewProjectRequest } from './projects/new-project-request.js';
import { NewProjectDialog } from './projects/NewProjectDialog.js';
import { ProjectsDisplay } from './projects/ProjectsDisplay.js';
import { useProjectsFilter } from './projects/ProjectsFilter.js';
import { ProjectsTable } from './projects/ProjectsTable.js';
import { RenameViewDialog, SaveViewButton } from './projects/view-controls.js';
import styles from './projects/projects.module.css';

export function ProjectsPage() {
  return <ProjectsList teamKey={null} viewId={null} />;
}

export function TeamProjectsPage({ teamKey }: { teamKey: string }) {
  return <ProjectsList teamKey={teamKey} viewId={null} />;
}

/** `/projects/view/:id`: a saved project view (SPEC-034 §7). */
export function ProjectViewPage({ viewId }: { viewId: string }) {
  return <ProjectsList teamKey={null} viewId={viewId} />;
}

/** A saved project view as the page needs it. */
interface SavedProjectView {
  readonly id: string;
  readonly name: string;
  readonly scope: 'workspace' | 'team' | 'personal';
  readonly ownerId: string;
  /** The stored filter, or null when it can't be read. */
  readonly filters: Filter | null;
  readonly display: ProjectViewState;
}

type SavedRead = 'loading' | 'missing' | SavedProjectView;

function ProjectsList({ teamKey, viewId }: { teamKey: string | null; viewId: string | null }) {
  const app = useApp();
  const data = useObserved(
    useCallback(() => {
      const pool = app.readyStore?.pool;
      if (pool === undefined) return null;
      return {
        ...readProjectList(pool),
        avatarNames: Object.fromEntries(pool.all(User).map((u) => [u.id, u.name])),
        mine: app.teams().map((t) => ({ id: t.id, key: t.key, name: t.name })),
        team: pool.all(Team).find((t) => t.key === teamKey)?.id ?? null,
      };
    }, [app, teamKey]),
  );
  // One string, so only a change to this view re-renders the page.
  const savedText = useObserved(
    useCallback((): string => {
      if (viewId === null) return '';
      const pool = app.readyStore?.pool;
      if (pool === undefined) return 'loading';
      const view = pool.get(CustomView, viewId);
      if (view === undefined || view.model !== 'project') return 'missing';
      return JSON.stringify({
        id: view.id,
        name: view.name,
        scope: view.scope,
        ownerId: view.ownerId,
        filters: view.filters,
        display: view.display,
      });
    }, [app, viewId]),
  );
  const saved = useMemo((): SavedRead | null => {
    if (viewId === null) return null;
    if (savedText === 'loading' || savedText === 'missing') return savedText;
    const row = JSON.parse(savedText) as Omit<SavedProjectView, 'filters' | 'display'> & {
      filters: unknown;
      display: unknown;
    };
    const filters = FilterSchema.safeParse(row.filters);
    return {
      ...row,
      filters: filters.success ? filters.data : null,
      display: readProjectViewState(row.display),
    };
  }, [viewId, savedText]);
  if (data === null || saved === 'loading') return null;
  if (saved === 'missing') return <NotFoundPage />;
  // The same page for another view starts again from that view's own settings.
  return <ProjectsBody key={viewId ?? 'all'} teamKey={teamKey} data={data} saved={saved} />;
}

type PageData = ProjectListData & {
  readonly avatarNames: Readonly<Record<string, string>>;
  readonly mine: readonly { id: string; key: string; name: string }[];
  readonly team: string | null;
};

function ProjectsBody({
  teamKey,
  data,
  saved,
}: {
  teamKey: string | null;
  data: PageData;
  saved: SavedProjectView | null;
}) {
  const app = useApp();
  const navigate = useNavigate();
  // A saved filter the controls can't say stays as it is; the controls narrow it (`extra`).
  const loaded = saved === null ? NO_CONDITIONS : fromFilter(saved.filters);
  const extra = saved !== null && loaded === undefined ? saved.filters : null;
  const [conditions, setConditions] = useState<Conditions>(loaded ?? NO_CONDITIONS);
  const [state, setState] = useState<ProjectViewState>(
    saved === null ? DEFAULT_PROJECT_VIEW_STATE : saved.display,
  );
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState(false);
  // Fixed when the page opens: only a saved view's relative dates read it (none exist yet).
  const [now] = useState(() => Date.now());
  const canCreate = data.mine.length > 0;
  useEffect(
    () =>
      onNewProjectRequest(() => {
        setCreating(true);
      }),
    [],
  );

  const scoped =
    teamKey === null
      ? data.rows
      : data.rows.filter((row) => data.team !== null && row.teamIds.includes(data.team));
  const own = toFilter(conditions);
  const filter = both(extra, own);
  const groups = projectView(scoped, filter, state, data.lookups, {
    now,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    me: app.session?.userId ?? null,
  });
  const shown = groups.reduce((n, g) => n + g.rows.length, 0);
  const leads = data.lookups.users.filter((u) => scoped.some((row) => row.leadId === u.id));

  // SPEC-034 §3: "Save view" makes a custom project view, exactly like an issue view.
  const saveNew = (name: string, scope: 'personal' | 'workspace' | 'team') => {
    const store = app.store;
    if (store === null) return;
    const id = uuidv7();
    void submitMutation(store, viewCreate, {
      id,
      model: 'project',
      name,
      scope: scope === 'team' ? (teamKey === null ? 'personal' : { team: teamKey }) : scope,
      filters: filter ?? MATCH_ALL,
      display: state,
    }).then((result) => {
      toastIfFailed(result);
      if (result.kind === 'confirmed' || result.kind === 'queued') {
        void navigate({ to: '/projects/view/$id', params: { id } });
      }
    });
  };
  // A filter the controls can't say is kept as saved: only the display is sent for it.
  const dirty =
    saved === null
      ? filter !== null || canonicalJson(state) !== canonicalJson(DEFAULT_PROJECT_VIEW_STATE)
      : canonicalJson(state) !== canonicalJson(saved.display) ||
        (extra === null &&
          canonicalJson(own ?? MATCH_ALL) !== canonicalJson(saved.filters ?? MATCH_ALL));
  const updateView = () => {
    const store = app.store;
    if (store === null || saved === null) return;
    void submitMutation(store, viewUpdate, {
      view: saved.id,
      ...(extra === null ? { filters: own ?? MATCH_ALL } : {}),
      display: state,
    }).then(toastIfFailed);
  };
  const deleteView = () => {
    const store = app.store;
    if (store === null || saved === null) return;
    void submitMutation(store, viewDelete, { view: saved.id }).then(toastIfFailed);
    void navigate({ to: '/projects' });
  };

  const filters = useProjectsFilter({
    conditions,
    onChange: setConditions,
    leads,
    teams: teamKey === null ? data.lookups.teams : [],
  });

  // F and Enter work anywhere over the list, its empty states too (the `list` scope).
  const content = useRef<HTMLDivElement>(null);
  const inContent = () => content.current?.contains(document.activeElement) === true;
  useCommand('filter:open', filters.open, { when: inContent });
  useCommand(
    'list:open',
    () => {
      const active = document.activeElement;
      if (active instanceof HTMLAnchorElement || active instanceof HTMLButtonElement) {
        active.click();
      }
    },
    { when: inContent },
  );
  // Focus lost to the page (arrival, a filtered-away row) comes back here.
  useEffect(() => {
    if (!filters.isOpen && document.activeElement === document.body) {
      content.current?.focus({ preventScroll: true });
    }
  });

  return (
    <>
      <PageHeader
        crumbs={
          saved !== null
            ? ['Projects', saved.name]
            : teamKey === null
              ? ['Projects']
              : [teamKey, 'Projects']
        }
        title={saved?.name ?? 'Projects'}
        actions={
          <>
            {saved !== null && (
              <>
                <FavoriteButton target={{ view: saved.id }} />
                <Menu
                  align="end"
                  trigger={
                    <IconButton size="sm" aria-label="View actions" icon={<MoreHorizontal />} />
                  }
                  items={[
                    {
                      type: 'item',
                      label: 'Rename view…',
                      onSelect: () => {
                        setRenaming(true);
                      },
                    },
                    { type: 'item', label: 'Delete view', onSelect: deleteView },
                  ]}
                />
              </>
            )}
            {canCreate && (
              <Button
                variant="ghost"
                size="sm"
                icon={<Plus />}
                onClick={() => {
                  setCreating(true);
                }}
              >
                New project
              </Button>
            )}
          </>
        }
      />
      {creating && canCreate && (
        <NewProjectDialog
          teamId={data.team}
          onClose={() => {
            setCreating(false);
          }}
        />
      )}
      {renaming && saved !== null && (
        <RenameViewDialog
          viewId={saved.id}
          name={saved.name}
          onClose={() => {
            setRenaming(false);
          }}
        />
      )}
      <div className={styles.listPage}>
        <div className={styles.bar}>
          <div className={styles.chips}>{filters.chips}</div>
          <div className={styles.barActions}>
            {saved === null
              ? dirty && <SaveViewButton teamKey={teamKey} onSave={saveNew} />
              : dirty && (
                  <Button size="sm" onClick={updateView}>
                    Update view
                  </Button>
                )}
            {filters.button}
            <ProjectsDisplay state={state} onChange={setState} />
          </div>
        </div>

        <div ref={content} tabIndex={-1} data-shortcut-scope="list" className={styles.content}>
          {scoped.length === 0 ? (
            <EmptyState
              icon={<FolderKanban />}
              title="No projects yet"
              description="Create one to group issues toward an outcome."
            />
          ) : shown === 0 ? (
            <EmptyState
              icon={<FolderKanban />}
              title="No projects match these filters"
              description={
                filter === null
                  ? 'Every project here is completed or canceled.'
                  : 'No project fits all of the filters.'
              }
              action={
                <Button
                  variant="ghost"
                  onClick={() => {
                    if (filter === null) setState({ ...state, showClosed: true });
                    else setConditions(NO_CONDITIONS);
                  }}
                >
                  {filter === null ? 'Show completed and canceled' : 'Clear filters'}
                </Button>
              }
            />
          ) : (
            <ProjectsTable
              groups={groups}
              rows={scoped}
              grouped={state.grouping !== 'none'}
              properties={state.properties}
              names={data.avatarNames}
              teamKeys={data.teamKeys}
              listKey={`projects:${teamKey ?? saved?.id ?? 'all'}`}
            />
          )}
        </div>
      </div>
    </>
  );
}
