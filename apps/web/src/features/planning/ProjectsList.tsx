// The workspace and team projects pages (SPEC-034 §3, §7): every visible project from the
// replica, filtered, grouped and ordered by `projectView` (the domain's pure pipeline), so the
// list works offline. The controls are plain toggles and selects, as the rest of the planning UI.
import {
  DEFAULT_PROJECT_VIEW_STATE,
  FilterSchema,
  readProjectViewState,
  PROJECT_GROUPINGS,
  PROJECT_ORDERING_FIELDS,
  PROJECT_PROPERTIES,
  PROJECT_STATUSES,
  PROJECT_STATUS_NAMES,
  PRIORITIES,
  projectView,
  uuidv7,
  type Filter,
  type ProjectProperty,
  type ProjectViewState,
} from '@surface/domain';
import { CustomView, Team } from '@surface/domain/model';
import {
  canonicalJson,
  projectCreate,
  viewCreate,
  viewDelete,
  viewUpdate,
} from '@surface/operations';
import { Badge, Button, EmptyState } from '@surface/ui';
import { Link, useNavigate } from '@tanstack/react-router';
import { FolderKanban } from 'lucide-react';
import { useCallback, useMemo, useState, type FormEvent } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { NotFoundPage } from '../../pages/NotFoundPage.js';
import { PageHeader } from '../../shell/PageHeader.js';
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
import styles from './planning.module.css';

const priorityName = (value: number): string =>
  PRIORITIES.find((p) => p.value === value)?.label ?? '';

const GROUPING_NAMES = {
  none: 'No grouping',
  status: 'Status',
  lead: 'Lead',
  priority: 'Priority',
  team: 'Team',
} as const;
const ORDERING_NAMES = {
  name: 'Name',
  status: 'Status',
  priority: 'Priority',
  targetDate: 'Target date',
  updatedAt: 'Last updated',
  createdAt: 'Last created',
} as const;
const PROPERTY_NAMES: Readonly<Record<ProjectProperty, string>> = {
  lead: 'Lead',
  status: 'Status',
  priority: 'Priority',
  targetDate: 'Target date',
  teams: 'Teams',
  progress: 'Progress',
};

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
  const [saving, setSaving] = useState(false);
  const [viewName, setViewName] = useState('');
  const [viewScope, setViewScope] = useState<'personal' | 'workspace' | 'team'>('personal');
  const [name, setName] = useState('');
  const [leadTeam, setLeadTeam] = useState('');
  // Fixed when the page opens: only a saved view's relative dates read it (none exist yet).
  const [now] = useState(() => Date.now());
  if (data === null) return null;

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
  const createTeam = leadTeam !== '' ? leadTeam : (data.team ?? data.mine[0]?.id);
  const has = (property: ProjectProperty) => state.properties.includes(property);
  const set = (patch: Partial<ProjectViewState>) => {
    setState({ ...state, ...patch });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const store = app.store;
    const value = name.trim();
    if (store === null || value === '' || createTeam === undefined) return;
    const id = uuidv7();
    setName('');
    void submitMutation(store, projectCreate, { id, name: value, team: createTeam }).then(
      (result) => {
        toastIfFailed(result);
        if (result.kind === 'confirmed' || result.kind === 'queued') {
          void navigate({ to: '/project/$id', params: { id } });
        }
      },
    );
  };

  // SPEC-034 §3: "Save view" makes a custom project view, exactly like an issue view.
  const saveNew = (event: FormEvent) => {
    event.preventDefault();
    const store = app.store;
    const value = viewName.trim();
    if (store === null || value === '') return;
    const id = uuidv7();
    const scope =
      viewScope === 'team' ? (teamKey === null ? 'personal' : { team: teamKey }) : viewScope;
    void submitMutation(store, viewCreate, {
      id,
      model: 'project',
      name: value,
      scope,
      filters: filter ?? MATCH_ALL,
      display: state,
    }).then((result) => {
      toastIfFailed(result);
      if (result.kind === 'confirmed' || result.kind === 'queued') {
        setSaving(false);
        setViewName('');
        void navigate({ to: '/projects/view/$id', params: { id } });
      }
    });
  };
  // A filter the controls can't say is kept as saved: only the display is sent for it.
  const dirty =
    saved !== null &&
    (canonicalJson(state) !== canonicalJson(saved.display) ||
      (extra === null &&
        canonicalJson(own ?? MATCH_ALL) !== canonicalJson(saved.filters ?? MATCH_ALL)));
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

  const toggleStatus = (status: string) => {
    const has = conditions.statuses.includes(status);
    setConditions({
      ...conditions,
      statuses: has
        ? conditions.statuses.filter((s) => s !== status)
        : [...conditions.statuses, status],
    });
  };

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
        actions={saved === null ? undefined : <FavoriteButton target={{ view: saved.id }} />}
      />
      <div className={styles.page}>
        {data.mine.length > 0 && (
          <form className={styles.row} onSubmit={submit}>
            <input
              className={`${styles.control} ${styles.grow}`}
              value={name}
              aria-label="New project name"
              placeholder="New project"
              onChange={(event) => {
                setName(event.target.value);
              }}
            />
            {teamKey === null && (
              <select
                className={styles.control}
                aria-label="Lead team"
                value={createTeam}
                onChange={(event) => {
                  setLeadTeam(event.target.value);
                }}
              >
                {data.mine.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            )}
            <Button type="submit">Create project</Button>
          </form>
        )}

        <div className={styles.row}>
          {saved === null ? (
            <Button
              variant="ghost"
              onClick={() => {
                setSaving(!saving);
              }}
            >
              Save view
            </Button>
          ) : (
            <>
              {dirty && <Button onClick={updateView}>Update view</Button>}
              <Button variant="ghost" onClick={deleteView}>
                Delete view
              </Button>
            </>
          )}
        </div>
        {saving && saved === null && (
          <form className={styles.row} onSubmit={saveNew}>
            <input
              className={`${styles.control} ${styles.grow}`}
              value={viewName}
              aria-label="View name"
              placeholder="View name"
              onChange={(event) => {
                setViewName(event.target.value);
              }}
            />
            <select
              className={styles.control}
              aria-label="Who sees the view"
              value={viewScope}
              onChange={(event) => {
                const next = ['personal', 'workspace', 'team'].find(
                  (v) => v === event.target.value,
                );
                if (next === 'personal' || next === 'workspace' || next === 'team')
                  setViewScope(next);
              }}
            >
              <option value="personal">Only me</option>
              <option value="workspace">Everyone</option>
              {teamKey !== null && <option value="team">{teamKey} members</option>}
            </select>
            <Button type="submit">Save</Button>
          </form>
        )}

        {scoped.length > 0 && (
          <>
            <div className={styles.toolbar} role="group" aria-label="Filter by status">
              {PROJECT_STATUSES.map((status) => (
                <button
                  key={status}
                  type="button"
                  className={styles.toggle}
                  aria-pressed={conditions.statuses.includes(status)}
                  onClick={() => {
                    toggleStatus(status);
                  }}
                >
                  {PROJECT_STATUS_NAMES[status]}
                </button>
              ))}
              <select
                className={styles.control}
                aria-label="Filter by lead"
                value={conditions.lead}
                onChange={(event) => {
                  setConditions({ ...conditions, lead: event.target.value });
                }}
              >
                <option value="">Any lead</option>
                {leads.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.displayName}
                  </option>
                ))}
              </select>
              {teamKey === null && (
                <select
                  className={styles.control}
                  aria-label="Filter by team"
                  value={conditions.team}
                  onChange={(event) => {
                    setConditions({ ...conditions, team: event.target.value });
                  }}
                >
                  <option value="">Any team</option>
                  {data.lookups.teams.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              )}
              <select
                className={styles.control}
                aria-label="Filter by priority"
                value={conditions.priority}
                onChange={(event) => {
                  setConditions({ ...conditions, priority: event.target.value });
                }}
              >
                <option value="">Any priority</option>
                {PRIORITIES.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
              {filter !== null && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    setConditions(NO_CONDITIONS);
                  }}
                >
                  Clear filters
                </Button>
              )}
            </div>
            <details className={styles.display}>
              <summary>Display</summary>
              <div className={styles.toolbar}>
                <label className={styles.field}>
                  Grouping
                  <select
                    className={styles.control}
                    value={state.grouping}
                    onChange={(event) => {
                      const grouping = PROJECT_GROUPINGS.find((g) => g === event.target.value);
                      if (grouping !== undefined) set({ grouping });
                    }}
                  >
                    {PROJECT_GROUPINGS.map((g) => (
                      <option key={g} value={g}>
                        {GROUPING_NAMES[g]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className={styles.field}>
                  Ordering
                  <select
                    className={styles.control}
                    value={state.ordering.field}
                    onChange={(event) => {
                      const field = PROJECT_ORDERING_FIELDS.find((f) => f === event.target.value);
                      if (field !== undefined) set({ ordering: { ...state.ordering, field } });
                    }}
                  >
                    {PROJECT_ORDERING_FIELDS.map((f) => (
                      <option key={f} value={f}>
                        {ORDERING_NAMES[f]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className={styles.check}>
                  <input
                    type="checkbox"
                    checked={state.ordering.reversed}
                    onChange={(event) => {
                      set({ ordering: { ...state.ordering, reversed: event.target.checked } });
                    }}
                  />
                  Reverse order
                </label>
                <label className={styles.check}>
                  <input
                    type="checkbox"
                    checked={state.showClosed}
                    onChange={(event) => {
                      set({ showClosed: event.target.checked });
                    }}
                  />
                  Show completed and canceled
                </label>
                <label className={styles.check}>
                  <input
                    type="checkbox"
                    checked={state.showEmptyGroups}
                    onChange={(event) => {
                      set({ showEmptyGroups: event.target.checked });
                    }}
                  />
                  Show empty groups
                </label>
              </div>
              <div className={styles.toolbar} role="group" aria-label="Display properties">
                {PROJECT_PROPERTIES.map((property) => (
                  <label key={property} className={styles.check}>
                    <input
                      type="checkbox"
                      checked={has(property)}
                      onChange={(event) => {
                        set({
                          properties: PROJECT_PROPERTIES.filter((p) =>
                            p === property ? event.target.checked : has(p),
                          ),
                        });
                      }}
                    />
                    {PROPERTY_NAMES[property]}
                  </label>
                ))}
              </div>
            </details>
          </>
        )}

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
              filter === null ? (
                <Button
                  variant="ghost"
                  onClick={() => {
                    set({ showClosed: true });
                  }}
                >
                  Show completed and canceled
                </Button>
              ) : (
                <Button
                  variant="ghost"
                  onClick={() => {
                    setConditions(NO_CONDITIONS);
                  }}
                >
                  Clear filters
                </Button>
              )
            }
          />
        ) : (
          groups.map((group) => (
            <section key={group.key} aria-label={group.name}>
              {state.grouping !== 'none' && (
                <h2 className={styles.groupHeader}>
                  {group.name}
                  {group.deactivated && <span className={styles.muted}>(deactivated)</span>}
                  <span className={styles.muted}>{group.rows.length}</span>
                </h2>
              )}
              <ul className={styles.list}>
                {group.rows.map((project) => (
                  <li key={project.id} className={styles.item}>
                    <Link to="/project/$id" params={{ id: project.id }} className={styles.link}>
                      <span className={styles.name}>{project.name}</span>
                    </Link>
                    {has('lead') && (
                      <span className={styles.cell}>
                        {data.lookups.users.find((u) => u.id === project.leadId)?.displayName ?? ''}
                      </span>
                    )}
                    {has('teams') && (
                      <span className={styles.cell}>
                        {project.teamIds.map((id) => data.teamKeys[id] ?? '').join(', ')}
                      </span>
                    )}
                    {has('priority') && project.priority !== 0 && (
                      <span className={styles.cell}>{priorityName(project.priority)}</span>
                    )}
                    {has('targetDate') && (
                      <span className={styles.cell}>{project.targetDate ?? ''}</span>
                    )}
                    {has('progress') && (
                      <span className={styles.cell} aria-label="Progress">
                        {project.percent === null ? '' : `${String(project.percent)}%`}
                      </span>
                    )}
                    {has('status') && <Badge>{PROJECT_STATUS_NAMES[project.status]}</Badge>}
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </>
  );
}
