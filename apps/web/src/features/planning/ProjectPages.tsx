// One project's page (SPEC-033 §7): Overview and Issues tabs, the properties column, and the
// actions menu with delete. A deleted project's address offers to restore it (AC-10).
import {
  Issue,
  Project,
  ProjectMember,
  ProjectMilestone,
  ProjectTeam,
  Team,
  User,
  WorkflowStatus,
} from '@surface/domain/model';
import { completionRatio, issuePoints, progressTotals, type ProgressIssue } from '@surface/domain';
import {
  projectAddMember,
  projectAddTeam,
  projectDelete,
  projectProgress,
  projectRemoveMember,
  projectRemoveTeam,
  projectRestore,
  projectUpdate,
} from '@surface/operations';
import type { ReadonlyPool } from '@surface/sync-client';
import { Button, Dialog, EmptyState, IconButton, Menu, toast } from '@surface/ui';
import { Link, useNavigate } from '@tanstack/react-router';
import { FolderKanban, MoreHorizontal, PanelRight } from 'lucide-react';
import { useCallback, useState } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { PageHeader } from '../../shell/PageHeader.js';
import { FavoriteButton } from '../favorites/FavoriteButton.js';
import { copyText } from '../members/reset-link.js';
import { submitMutation, toastIfFailed } from '../teams/submit.js';
import { compareFractional } from './planning-helpers.js';
import { useProgress, type Progress } from './ProgressPanel.js';
import { ProjectIssues } from './projects/ProjectIssues.js';
import { ProjectMain } from './projects/ProjectMain.js';
import { ProjectSidebar } from './projects/ProjectSidebar.js';
import type { ProjectActions, ProjectFacts } from './projects/types.js';
import styles from './projects/projects.module.css';

export type ProjectTab = 'overview' | 'issues';

const readProgress = (result: {
  overall: Progress['totals'];
  series: Progress['series'];
}): Progress => ({
  totals: result.overall,
  series: result.series,
});

function readProject(pool: ReadonlyPool, projectId: string) {
  const project = pool.get(Project, projectId);
  if (project === undefined) return { kind: 'missing' as const };
  if (project.deletedAt !== null) return { kind: 'deleted' as const, name: project.name };

  const teams = pool.all(Team);
  const teamById = new Map(teams.map((t) => [t.id, t]));
  const categoryOf = new Map(pool.all(WorkflowStatus).map((s) => [s.id, s.category]));
  const issues = pool.all(Issue).filter((i) => i.projectId === projectId);
  const byMilestone = new Map<string, ProgressIssue[]>();
  for (const issue of issues) {
    const category = categoryOf.get(issue.statusId);
    const team = teamById.get(issue.teamId);
    if (issue.deletedAt !== null || issue.projectMilestoneId === null) continue;
    if (category === undefined || team === undefined) continue;
    const list = byMilestone.get(issue.projectMilestoneId) ?? [];
    list.push({ category, points: issuePoints(issue.estimate, team) });
    byMilestone.set(issue.projectMilestoneId, list);
  }
  const teamIds = [
    ...new Set([
      project.leadTeamId,
      ...pool
        .all(ProjectTeam)
        .filter((l) => l.projectId === projectId)
        .map((l) => l.teamId),
    ]),
  ];
  const memberIds = pool
    .all(ProjectMember)
    .filter((m) => m.projectId === projectId)
    .map((m) => m.userId);
  const facts: ProjectFacts = {
    id: projectId,
    name: project.name,
    icon: project.icon,
    color: project.color,
    summary: project.summary,
    status: project.status,
    priority: project.priority,
    leadId: project.leadId,
    startDate: project.startDate,
    targetDate: project.targetDate,
    teamIds,
    memberIds,
    // Private only while every team in it is (SPEC-033 §5.1).
    isPrivate: teamIds.every((id) => teamById.get(id)?.private === true),
    users: pool
      .all(User)
      .filter((u) => u.active || u.id === project.leadId || memberIds.includes(u.id))
      .map((u) => ({ id: u.id, name: u.name }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    teams: teams
      .map((t) => ({ id: t.id, name: t.name, isPrivate: t.private }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    milestones: pool
      .all(ProjectMilestone)
      .filter((m) => m.projectId === projectId)
      .sort((a, b) => compareFractional(a.sortOrder, b.sortOrder))
      .map((m) => {
        const totals = progressTotals(byMilestone.get(m.id) ?? []);
        return {
          id: m.id,
          name: m.name,
          description: m.description,
          targetDate: m.targetDate,
          issueCount: totals.scope.count,
          percent: totals.scope.points === 0 ? 0 : Math.round(completionRatio(totals) * 100),
        };
      }),
    version: issues
      .map((i) => `${i.id}:${i.statusId}:${String(i.estimate)}:${String(i.projectMilestoneId)}`)
      .join('|'),
  };
  return { kind: 'ready' as const, facts };
}

export function ProjectPage({
  projectId,
  tab = 'overview',
}: {
  projectId: string;
  tab?: ProjectTab;
}) {
  const app = useApp();
  const text = useObserved(
    useCallback((): string | null => {
      const pool = app.readyStore?.pool;
      return pool === undefined ? null : JSON.stringify(readProject(pool, projectId));
    }, [app, projectId]),
  );
  if (text === null) return null;
  const read = JSON.parse(text) as ReturnType<typeof readProject>;
  if (read.kind === 'ready') {
    return <ProjectBody key={projectId} project={read.facts} tab={tab} />;
  }
  const restore = () => {
    const store = app.store;
    if (store === null) return;
    void submitMutation(store, projectRestore, { project: projectId }).then(toastIfFailed);
  };
  return (
    <>
      <PageHeader crumbs={['Projects']} title="Project not found" />
      {read.kind === 'deleted' ? (
        <EmptyState
          icon={<FolderKanban />}
          title={`“${read.name}” was deleted`}
          description="It can be restored for 30 days, with its issues and milestones."
          action={<Button onClick={restore}>Restore project</Button>}
        />
      ) : (
        <EmptyState
          icon={<FolderKanban />}
          title="Project not found"
          description="It may have been deleted, or it belongs to a team you’re not in."
        />
      )}
    </>
  );
}

const SIDEBAR_KEY = 'surface.project.sidebar';

function ProjectBody({ project, tab }: { project: ProjectFacts; tab: ProjectTab }) {
  const app = useApp();
  const navigate = useNavigate();
  const projectId = project.id;
  const progress = useProgress(
    projectProgress,
    { project: projectId },
    readProgress,
    project.version,
  );
  const [deleting, setDeleting] = useState(false);
  /** The public team waiting for "make this project public" (SPEC-033 §5.2, AC-5). */
  const [publishing, setPublishing] = useState<readonly { id: string; name: string }[]>([]);
  const [sidebar, setSidebar] = useState(() => localStorage.getItem(SIDEBAR_KEY) !== 'hidden');

  const actions: ProjectActions = {
    update: (change) => {
      const store = app.store;
      if (store === null) return;
      void submitMutation(store, projectUpdate, { project: projectId, ...change }).then(
        toastIfFailed,
      );
    },
    setMembers: (ids) => {
      const store = app.store;
      if (store === null) return;
      for (const user of ids.filter((id) => !project.memberIds.includes(id))) {
        void submitMutation(store, projectAddMember, { project: projectId, user }).then(
          toastIfFailed,
        );
      }
      for (const user of project.memberIds.filter((id) => !ids.includes(id))) {
        void submitMutation(store, projectRemoveMember, { project: projectId, user }).then(
          toastIfFailed,
        );
      }
    },
    setTeams: (ids) => {
      const store = app.store;
      if (store === null) return;
      const added = project.teams.filter(
        (t) => ids.includes(t.id) && !project.teamIds.includes(t.id),
      );
      const needsConfirm = project.isPrivate ? added.filter((t) => !t.isPrivate) : [];
      if (needsConfirm.length > 0) setPublishing(needsConfirm);
      for (const team of added.filter((t) => !needsConfirm.includes(t))) {
        void submitMutation(store, projectAddTeam, { project: projectId, team: team.id }).then(
          toastIfFailed,
        );
      }
      for (const team of project.teamIds.filter((id) => !ids.includes(id))) {
        void submitMutation(store, projectRemoveTeam, { project: projectId, team }).then(
          toastIfFailed,
        );
      }
    },
  };

  const makePublic = () => {
    const store = app.store;
    if (store === null) return;
    for (const team of publishing) {
      void submitMutation(store, projectAddTeam, {
        project: projectId,
        team: team.id,
        confirmPublic: true,
      }).then(toastIfFailed);
    }
    setPublishing([]);
  };
  const remove = () => {
    const store = app.store;
    if (store === null) return;
    void submitMutation(store, projectDelete, { project: projectId }).then((result) => {
      toastIfFailed(result);
      if (result.kind !== 'confirmed' && result.kind !== 'queued') return;
      toast({
        message: `“${project.name}” was deleted`,
        action: {
          label: 'Restore',
          onAction: () => {
            void submitMutation(store, projectRestore, { project: projectId }).then(toastIfFailed);
          },
        },
      });
    });
    void navigate({ to: '/projects' });
  };
  const toggleSidebar = () => {
    localStorage.setItem(SIDEBAR_KEY, sidebar ? 'hidden' : 'shown');
    setSidebar(!sidebar);
  };

  const tabs = (
    <nav aria-label="Project tabs" className={styles.tabs}>
      <Link
        to="/project/$id"
        params={{ id: projectId }}
        className={styles.tab}
        aria-current={tab === 'overview' ? 'page' : undefined}
      >
        Overview
      </Link>
      <Link
        to="/project/$id/issues"
        params={{ id: projectId }}
        className={styles.tab}
        aria-current={tab === 'issues' ? 'page' : undefined}
      >
        Issues
      </Link>
    </nav>
  );
  const sidebarToggle = (
    <IconButton
      size="sm"
      className={styles.round}
      aria-label={sidebar ? 'Hide properties' : 'Show properties'}
      aria-pressed={sidebar}
      icon={<PanelRight />}
      onClick={toggleSidebar}
    />
  );

  return (
    <>
      <PageHeader
        crumbs={['Projects', project.name]}
        title={project.name}
        actions={
          <>
            <FavoriteButton target={{ project: projectId }} />
            <Menu
              align="end"
              trigger={
                <IconButton size="sm" aria-label="Project actions" icon={<MoreHorizontal />} />
              }
              items={[
                {
                  type: 'item',
                  label: 'Copy link',
                  onSelect: () => {
                    void copyText(
                      `${window.location.origin}/project/${projectId}`,
                      navigator.clipboard,
                    ).then((ok) => {
                      toast({ message: ok ? 'Link copied' : "Couldn't copy the link" });
                    });
                  },
                },
                { type: 'separator' },
                {
                  type: 'item',
                  label: 'Delete project…',
                  onSelect: () => {
                    setDeleting(true);
                  },
                },
              ]}
            />
          </>
        }
      />
      {deleting && (
        <Dialog
          open
          size="sm"
          onOpenChange={(open) => {
            if (!open) setDeleting(false);
          }}
          title={`Delete “${project.name}”?`}
          description="Its issues are kept and leave the project. You can restore it for 30 days."
          footer={
            <>
              <Button
                variant="ghost"
                onClick={() => {
                  setDeleting(false);
                }}
              >
                Cancel
              </Button>
              <Button variant="danger" onClick={remove}>
                Delete project
              </Button>
            </>
          }
        />
      )}
      {publishing.length > 0 && (
        <Dialog
          open
          size="sm"
          onOpenChange={(open) => {
            if (!open) setPublishing([]);
          }}
          title="Make this project public?"
          description={`Adding ${publishing.map((t) => t.name).join(', ')} makes the project's name, overview and milestones visible to everyone. It can't be made private again.`}
          footer={
            <>
              <Button
                variant="ghost"
                onClick={() => {
                  setPublishing([]);
                }}
              >
                Cancel
              </Button>
              <Button variant="primary" onClick={makePublic}>
                Make public
              </Button>
            </>
          }
        />
      )}
      {tab === 'issues' ? (
        <div className={styles.split}>
          <div className={styles.mainColumn}>
            <ProjectIssues
              projectId={projectId}
              projectName={project.name}
              teamIds={project.teamIds}
              tabs={tabs}
              trailing={sidebarToggle}
            />
          </div>
          {sidebar && <ProjectSidebar project={project} actions={actions} progress={progress} />}
        </div>
      ) : (
        <div className={styles.split}>
          <div className={styles.mainColumn}>
            <div className={styles.bar}>
              {tabs}
              <div className={styles.barActions}>{sidebarToggle}</div>
            </div>
            <ProjectMain project={project} actions={actions} />
          </div>
          {sidebar && <ProjectSidebar project={project} actions={actions} progress={progress} />}
        </div>
      )}
    </>
  );
}
