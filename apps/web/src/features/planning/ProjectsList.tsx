// The workspace and team projects pages (SPEC-034 §3, §7): every visible project from the
// replica, filtered, grouped and ordered by `projectView` (the domain's pure pipeline), so the
// list works offline. The controls are plain toggles and selects, as the rest of the planning UI.
import {
  DEFAULT_PROJECT_VIEW_STATE,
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
import { Team } from '@surface/domain/model';
import { projectCreate } from '@surface/operations';
import { Badge, Button, EmptyState } from '@surface/ui';
import { Link, useNavigate } from '@tanstack/react-router';
import { FolderKanban } from 'lucide-react';
import { useCallback, useState, type FormEvent } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { PageHeader } from '../../shell/PageHeader.js';
import { submitMutation, toastIfFailed } from '../teams/submit.js';
import { readProjectList } from './project-rows.js';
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

/** What the filter controls hold; `toFilter` turns it into the document a saved view stores. */
interface Conditions {
  readonly statuses: readonly string[];
  readonly lead: string;
  readonly team: string;
  readonly priority: string;
}
const NO_CONDITIONS: Conditions = { statuses: [], lead: '', team: '', priority: '' };

function toFilter(c: Conditions): Filter | null {
  const parts: Filter[] = [];
  if (c.statuses.length > 0) parts.push({ field: 'status', op: 'in', value: [...c.statuses] });
  if (c.lead !== '') parts.push({ field: 'lead', op: 'eq', value: c.lead });
  if (c.team !== '') parts.push({ field: 'team', op: 'in', value: [c.team] });
  if (c.priority !== '') parts.push({ field: 'priority', op: 'eq', value: Number(c.priority) });
  return parts.length === 0 ? null : parts.length === 1 ? (parts[0] ?? null) : { and: parts };
}

export function ProjectsPage() {
  return <ProjectsList teamKey={null} />;
}

export function TeamProjectsPage({ teamKey }: { teamKey: string }) {
  return <ProjectsList teamKey={teamKey} />;
}

function ProjectsList({ teamKey }: { teamKey: string | null }) {
  const app = useApp();
  const navigate = useNavigate();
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
  const [conditions, setConditions] = useState<Conditions>(NO_CONDITIONS);
  const [state, setState] = useState<ProjectViewState>(DEFAULT_PROJECT_VIEW_STATE);
  const [name, setName] = useState('');
  const [leadTeam, setLeadTeam] = useState('');
  // Fixed when the page opens: only a saved view's relative dates read it (none exist yet).
  const [now] = useState(() => Date.now());
  if (data === null) return null;

  const scoped =
    teamKey === null
      ? data.rows
      : data.rows.filter((row) => data.team !== null && row.teamIds.includes(data.team));
  const filter = toFilter(conditions);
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
        crumbs={teamKey === null ? ['Projects'] : [teamKey, 'Projects']}
        title="Projects"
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
