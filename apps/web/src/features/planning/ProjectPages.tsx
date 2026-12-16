// The projects list and one project's page (SPEC-033 §7).
import { Issue, Project, ProjectMilestone, Team, User } from '@surface/domain/model';
import { PROJECT_STATUSES, uuidv7, type ProjectStatus } from '@surface/domain';
import {
  milestoneCreate,
  milestoneDelete,
  projectCreate,
  projectDelete,
  projectProgress,
  projectUpdate,
  type InputOf,
} from '@surface/operations';
import { Badge, Button, Dialog, EmptyState, IconButton } from '@surface/ui';
import { Link, useNavigate } from '@tanstack/react-router';
import { FolderKanban, X } from 'lucide-react';
import { useCallback, useState, type FormEvent } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { PageHeader } from '../../shell/PageHeader.js';
import { IssueList } from '../issues/IssueList.js';
import { submitMutation, toastIfFailed } from '../teams/submit.js';
import { compareFractional } from './planning-helpers.js';
import { usePlanningRows } from './planning-rows.js';
import { ProgressPanel, useProgress, type Progress } from './ProgressPanel.js';
import { ProjectOverview } from './ProjectOverview.js';
import styles from './planning.module.css';

const STATUS_LABELS: Readonly<Record<ProjectStatus, string>> = {
  backlog: 'Backlog',
  planned: 'Planned',
  in_progress: 'In progress',
  paused: 'Paused',
  completed: 'Completed',
  canceled: 'Canceled',
};

export function ProjectsPage() {
  const app = useApp();
  const navigate = useNavigate();
  const data = useObserved(
    useCallback(() => {
      const pool = app.readyStore?.pool;
      if (pool === undefined) return null;
      return {
        teams: app.teams().map((t) => ({ id: t.id, key: t.key, name: t.name })),
        projects: pool
          .all(Project)
          .filter((p) => p.deletedAt === null)
          .map((p) => ({ id: p.id, name: p.name, status: p.status, targetDate: p.targetDate }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      };
    }, [app]),
  );
  const [name, setName] = useState('');
  const [team, setTeam] = useState('');
  if (data === null) return null;
  const teamId = team === '' ? data.teams[0]?.id : team;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const store = app.store;
    const value = name.trim();
    if (store === null || value === '' || teamId === undefined) return;
    const id = uuidv7();
    setName('');
    void submitMutation(store, projectCreate, { id, name: value, team: teamId }).then((result) => {
      toastIfFailed(result);
      if (result.kind === 'confirmed' || result.kind === 'queued') {
        void navigate({ to: '/project/$id', params: { id } });
      }
    });
  };
  return (
    <>
      <PageHeader crumbs={['Projects']} title="Projects" />
      <div className={styles.page}>
        {data.teams.length > 0 && (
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
            <select
              className={styles.control}
              aria-label="Lead team"
              value={teamId}
              onChange={(event) => {
                setTeam(event.target.value);
              }}
            >
              {data.teams.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            <Button type="submit">Create project</Button>
          </form>
        )}
        {data.projects.length === 0 ? (
          <EmptyState
            icon={<FolderKanban />}
            title="No projects yet"
            description="A project groups the issues behind one outcome."
          />
        ) : (
          <ul className={styles.list}>
            {data.projects.map((project) => (
              <li key={project.id} className={styles.item}>
                <Link to="/project/$id" params={{ id: project.id }} className={styles.link}>
                  <span className={styles.name}>{project.name}</span>
                  {project.targetDate !== null && (
                    <span className={styles.muted}>{project.targetDate}</span>
                  )}
                </Link>
                <Badge>{STATUS_LABELS[project.status]}</Badge>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

type Change = Omit<InputOf<typeof projectUpdate>, 'project'>;

const readProgress = (result: {
  overall: Progress['totals'];
  series: Progress['series'];
}): Progress => ({
  totals: result.overall,
  series: result.series,
});

export function ProjectPage({ projectId }: { projectId: string }) {
  const app = useApp();
  const data = useObserved(
    useCallback(() => {
      const pool = app.readyStore?.pool;
      if (pool === undefined) return null;
      const project = pool.get(Project, projectId);
      if (project === undefined || project.deletedAt !== null) return { project: null };
      const issues = pool.all(Issue).filter((i) => i.projectId === projectId);
      return {
        project: {
          name: project.name,
          summary: project.summary,
          status: project.status,
          leadId: project.leadId,
          startDate: project.startDate,
          targetDate: project.targetDate,
          team: pool.get(Team, project.leadTeamId)?.name ?? '',
        },
        users: pool
          .all(User)
          .filter((u) => u.active || u.id === project.leadId)
          .map((u) => ({ id: u.id, name: u.name }))
          .sort((a, b) => a.name.localeCompare(b.name)),
        milestones: pool
          .all(ProjectMilestone)
          .filter((m) => m.projectId === projectId)
          .sort((a, b) => compareFractional(a.sortOrder, b.sortOrder))
          .map((m) => ({ id: m.id, name: m.name, targetDate: m.targetDate })),
        version: issues
          .map((i) => `${i.id}:${i.statusId}:${String(i.estimate)}:${String(i.projectMilestoneId)}`)
          .join('|'),
      };
    }, [app, projectId]),
  );
  if (data === null) return null;
  if (data.project === null || data.users === undefined || data.milestones === undefined) {
    return (
      <>
        <PageHeader crumbs={['Projects']} title="Project not found" />
        <EmptyState
          icon={<FolderKanban />}
          title="Project not found"
          description="It may have been deleted, or it belongs to a team you’re not in."
        />
      </>
    );
  }
  return (
    <ProjectBody
      key={projectId}
      projectId={projectId}
      project={data.project}
      users={data.users}
      milestones={data.milestones}
      version={data.version}
    />
  );
}

function ProjectBody({
  projectId,
  project,
  users,
  milestones,
  version,
}: {
  projectId: string;
  project: {
    name: string;
    summary: string;
    status: ProjectStatus;
    leadId: string | null;
    startDate: string | null;
    targetDate: string | null;
    team: string;
  };
  users: readonly { id: string; name: string }[];
  milestones: readonly { id: string; name: string; targetDate: string | null }[];
  version: string;
}) {
  const app = useApp();
  const navigate = useNavigate();
  const groups = usePlanningRows('projectId', projectId);
  const progress = useProgress(projectProgress, { project: projectId }, readProgress, version);
  const [milestone, setMilestone] = useState('');
  const [deleting, setDeleting] = useState(false);

  const update = async (change: Change) => {
    const store = app.store;
    if (store === null) return;
    toastIfFailed(await submitMutation(store, projectUpdate, { project: projectId, ...change }));
  };
  const addMilestone = (event: FormEvent) => {
    event.preventDefault();
    const store = app.store;
    const name = milestone.trim();
    if (store === null || name === '') return;
    setMilestone('');
    void submitMutation(store, milestoneCreate, { id: uuidv7(), project: projectId, name }).then(
      toastIfFailed,
    );
  };
  const remove = () => {
    const store = app.store;
    if (store === null) return;
    void submitMutation(store, projectDelete, { project: projectId }).then(toastIfFailed);
    void navigate({ to: '/projects' });
  };

  return (
    <>
      <PageHeader
        crumbs={['Projects', project.name]}
        title={project.name}
        actions={
          <Button
            variant="ghost"
            onClick={() => {
              setDeleting(true);
            }}
          >
            Delete project
          </Button>
        }
      />
      {deleting && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setDeleting(false);
          }}
          title={`Delete “${project.name}”?`}
        >
          <p className={styles.muted}>Its issues are kept and leave the project.</p>
          <div className={styles.row}>
            <Button onClick={remove}>Delete project</Button>
            <Button
              variant="ghost"
              onClick={() => {
                setDeleting(false);
              }}
            >
              Cancel
            </Button>
          </div>
        </Dialog>
      )}
      <div className={styles.page}>
        <div className={styles.fields}>
          <label className={styles.field}>
            Name
            <input
              className={styles.control}
              defaultValue={project.name}
              key={project.name}
              onBlur={(event) => {
                const value = event.target.value.trim();
                if (value !== '' && value !== project.name) void update({ name: value });
              }}
            />
          </label>
          <label className={styles.field}>
            Summary
            <input
              className={styles.control}
              defaultValue={project.summary}
              key={project.summary}
              maxLength={255}
              onBlur={(event) => {
                const value = event.target.value.trim();
                if (value !== project.summary) void update({ summary: value });
              }}
            />
          </label>
          <label className={styles.field}>
            Status
            <select
              className={styles.control}
              value={project.status}
              onChange={(event) => {
                const status = PROJECT_STATUSES.find((s) => s === event.target.value);
                if (status !== undefined) void update({ status });
              }}
            >
              {PROJECT_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABELS[s]}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.field}>
            Lead
            <select
              className={styles.control}
              value={project.leadId ?? ''}
              onChange={(event) =>
                void update({ lead: event.target.value === '' ? null : event.target.value })
              }
            >
              <option value="">No lead</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.field}>
            Start date
            <input
              type="date"
              className={styles.control}
              value={project.startDate ?? ''}
              onChange={(event) =>
                void update({ startDate: event.target.value === '' ? null : event.target.value })
              }
            />
          </label>
          <label className={styles.field}>
            Target date
            <input
              type="date"
              className={styles.control}
              value={project.targetDate ?? ''}
              onChange={(event) =>
                void update({ targetDate: event.target.value === '' ? null : event.target.value })
              }
            />
          </label>
        </div>
        <ProjectOverview projectId={projectId} />
        <ProgressPanel state={progress} />
        <section className={styles.section} aria-labelledby="project-milestones">
          <h2 className={styles.heading} id="project-milestones">
            Milestones
          </h2>
          {milestones.length > 0 && (
            <ul className={styles.list}>
              {milestones.map((m) => (
                <li key={m.id} className={styles.item}>
                  <span className={`${styles.name} ${styles.grow}`}>{m.name}</span>
                  {m.targetDate !== null && <span className={styles.muted}>{m.targetDate}</span>}
                  <IconButton
                    aria-label={`Delete milestone ${m.name}`}
                    size="sm"
                    icon={<X />}
                    onClick={() => {
                      const store = app.store;
                      if (store === null) return;
                      void submitMutation(store, milestoneDelete, { milestone: m.id }).then(
                        toastIfFailed,
                      );
                    }}
                  />
                </li>
              ))}
            </ul>
          )}
          <form className={styles.row} onSubmit={addMilestone}>
            <input
              className={`${styles.control} ${styles.grow}`}
              value={milestone}
              aria-label="New milestone name"
              placeholder="New milestone"
              onChange={(event) => {
                setMilestone(event.target.value);
              }}
            />
            <Button type="submit" size="sm">
              Add milestone
            </Button>
          </form>
        </section>
        {groups.length === 0 ? (
          <EmptyState
            icon={<FolderKanban />}
            title="No issues in this project"
            description="Set an issue’s project to see it here."
          />
        ) : (
          <IssueList
            ariaLabel={`Issues in ${project.name}`}
            listKey={`project:${projectId}`}
            href={`/project/${projectId}`}
            groups={groups}
          />
        )}
      </div>
    </>
  );
}
