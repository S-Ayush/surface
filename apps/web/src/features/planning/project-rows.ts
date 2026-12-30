// What the projects pages read from the replica (SPEC-034 §5): every visible project with the
// teams and members it has, and its progress. Projects are eager, so the list, its filters and
// its progress all work offline. SPEC-034 §5 sends the progress column to one batched
// `project.progress` call; the replica already holds each issue the user may see, and
// `progressTotals` is the function the server runs, so the percentage is computed here instead
// and stays right offline (the project page's graph still asks the server).
import {
  completionRatio,
  issuePoints,
  progressTotals,
  type ProgressIssue,
  type ProjectLookups,
  type ProjectViewRow,
} from '@surface/domain';
import {
  Issue,
  Project,
  ProjectMember,
  ProjectTeam,
  Team,
  User,
  WorkflowStatus,
} from '@surface/domain/model';
import type { ReadonlyPool } from '@surface/sync-client';

export interface ProjectListRow extends ProjectViewRow {
  readonly icon: string | null;
  readonly color: string;
  /** The project's live issues, as this replica sees them. */
  readonly issueCount: number;
  /** Completed share of the scope by points, 0 to 100; null while the scope is empty. */
  readonly percent: number | null;
}

export interface ProjectListData {
  readonly rows: ProjectListRow[];
  readonly lookups: ProjectLookups;
  /** Team key by id, for the "teams" property. */
  readonly teamKeys: Readonly<Record<string, string>>;
}

export function readProjectList(pool: ReadonlyPool): ProjectListData {
  const teams = pool.all(Team);
  const teamById = new Map(teams.map((team) => [team.id, team]));
  const categoryOf = new Map(pool.all(WorkflowStatus).map((s) => [s.id, s.category]));

  const progressIssues = new Map<string, ProgressIssue[]>();
  const issueCounts = new Map<string, number>();
  for (const issue of pool.all(Issue)) {
    if (issue.projectId === null || issue.deletedAt !== null) continue;
    const category = categoryOf.get(issue.statusId);
    const team = teamById.get(issue.teamId);
    if (category === undefined || team === undefined) continue;
    issueCounts.set(issue.projectId, (issueCounts.get(issue.projectId) ?? 0) + 1);
    const list = progressIssues.get(issue.projectId) ?? [];
    list.push({ category, points: issuePoints(issue.estimate, team) });
    progressIssues.set(issue.projectId, list);
  }

  const teamIds = new Map<string, string[]>();
  for (const link of pool.all(ProjectTeam)) {
    const list = teamIds.get(link.projectId) ?? [];
    list.push(link.teamId);
    teamIds.set(link.projectId, list);
  }
  const memberIds = new Map<string, string[]>();
  for (const member of pool.all(ProjectMember)) {
    const list = memberIds.get(member.projectId) ?? [];
    list.push(member.userId);
    memberIds.set(member.projectId, list);
  }

  const rows = pool
    .all(Project)
    .filter((project) => project.deletedAt === null && project.archivedAt === null)
    .map((project): ProjectListRow => {
      const totals = progressTotals(progressIssues.get(project.id) ?? []);
      return {
        id: project.id,
        name: project.name,
        icon: project.icon,
        color: project.color,
        issueCount: issueCounts.get(project.id) ?? 0,
        status: project.status,
        priority: project.priority,
        leadId: project.leadId,
        leadTeamId: project.leadTeamId,
        memberIds: memberIds.get(project.id) ?? [],
        teamIds: [...new Set([project.leadTeamId, ...(teamIds.get(project.id) ?? [])])],
        startDate: project.startDate,
        targetDate: project.targetDate,
        creatorId: project.creatorId,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
        percent: totals.scope.points === 0 ? null : Math.round(completionRatio(totals) * 100),
      };
    });

  return {
    rows,
    lookups: {
      users: pool
        .all(User)
        .map((user) => ({ id: user.id, displayName: user.displayName, deactivated: !user.active })),
      teams: teams.map((team) => ({ id: team.id, name: team.name })),
    },
    teamKeys: Object.fromEntries(teams.map((team) => [team.id, team.key])),
  };
}
