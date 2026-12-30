/** The project and milestone handlers (SPEC-033 §6). */
import { overwriteGuard } from '../overwrite-guard.js';
import {
  addProjectTeam,
  EMPTY_DOC,
  fractionalKeyBetween,
  issuePoints,
  isStatusCategory,
  progressSeries,
  projectMemberId,
  projectProgress as computeProgress,
  projectStatusTimestamps,
  projectTeamId,
  PROJECT_MESSAGES,
  removeProjectTeam,
  RETENTION_HOURS,
  type ProgressSpan,
  type ProjectStatus,
  isDocJson,
  defineFilterFields,
  PROJECT_FILTER_FIELDS,
  type Filter,
} from '@surface/domain';
import * as ops from '@surface/operations';
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import {
  issues,
  projectContent,
  projectMembers,
  projectMilestones,
  projects,
  projectTeams,
  teams,
  workflowStatuses,
} from '../../db/schema/index.js';
import { uuidv7 } from '../../db/uuidv7.js';
import { handler, type HandlerContext } from '../../executor/context.js';
import { SurfaceError } from '../../executor/errors.js';
import { defineFilterModel } from '../../executor/filter-sql.js';
import { defineListModel, visibleTo } from '../../executor/list.js';
import { mentionFacts } from '../../mentions/text.js';
import { userNames } from '../../mentions/lookups.js';
import { documentEnv } from '../documents/access.js';
import { purgeProjectDocuments, rewriteProjectDocuments } from '../documents/core.js';
import { descriptionInput } from '../issues/access.js';
import { creatorOf, optionalId } from '../issues/shared.js';
import { resolved } from '../teams/shared.js';
import {
  checkDates,
  conflict,
  invalid,
  lockProject,
  milestoneOutput,
  participating,
  projectDetail,
  projectOutput,
  PROJECT_DELETED,
} from './core.js';

const projectIdOf = (ctx: HandlerContext) => resolved(ctx.refs['project'], 'project').id;
const emit = (ctx: HandlerContext, type: string, id: string) =>
  ctx.emit({ type, subject: { type: 'project', id } });

/** The same filter document as a project view (`PROJECT_FILTER_FIELDS`), and the name. */
export const projectListModel = defineListModel({
  table: projects,
  filter: defineFilterModel({
    fields: defineFilterFields({
      ...PROJECT_FILTER_FIELDS,
      id: { type: 'ref' },
      name: { type: 'text' },
    }),
    columns: (scope) => ({
      id: sql`${projects.id}`,
      name: sql`${projects.name}`,
      status: sql`${projects.status}`,
      priority: sql`${projects.priority}`,
      lead: sql`${projects.leadId}`,
      member: sql`ARRAY(SELECT m.user_id FROM project_members m WHERE m.project_id = ${projects.id})`,
      // A team the actor can't see is not one a filter can ask about.
      team: sql`ARRAY(SELECT pt.team_id FROM project_teams pt JOIN teams t ON t.id = pt.team_id
        WHERE pt.project_id = ${projects.id}
          AND t.sync_groups && ${sql.param([...scope.groups])}::text[])`,
      startDate: sql`${projects.startDate}`,
      targetDate: sql`${projects.targetDate}`,
      creator: sql`${projects.creatorId}`,
    }),
  }),
  filterRefs: { lead: 'UserRef', creator: 'UserRef', member: 'UserRef', team: 'TeamRef' },
  order: {
    name: 'text',
    priority: 'number',
    startDate: 'day',
    targetDate: 'day',
    createdAt: 'instant',
    updatedAt: 'instant',
  },
  defaultOrder: { field: 'name', direction: 'asc' },
  teamColumn: 'leadTeamId',
  deletedColumn: 'deletedAt',
});

const list = handler(ops.projectList, async (ctx, input) => {
  const teamId = optionalId(ctx, 'team');
  const conditions: Filter[] = input.filter === undefined ? [] : [input.filter];
  if (teamId !== undefined) conditions.push({ field: 'team', op: 'in', value: [teamId] });
  const page = await ctx.query.list(projectListModel, {
    ...input,
    ...(conditions.length === 0 ? {} : { filter: { and: conditions } }),
  });
  return { ...page, nodes: page.nodes.map(projectOutput) };
});

const create = handler(ops.projectCreate, async (ctx, input) => {
  const teamId = resolved(ctx.refs['team'], 'team').id;
  const [team] = await ctx.tx
    .select({ id: teams.id })
    .from(teams)
    .where(eq(teams.id, teamId))
    .for('share');
  if (team === undefined) throw conflict('team', 'That team was deleted. Choose another team.');
  const startDate = input.startDate ?? null;
  const targetDate = input.targetDate ?? null;
  checkDates(startDate, targetDate);
  const status: ProjectStatus = input.status ?? 'backlog';
  const row = await ctx.repo.insert('Project', {
    id: input.id ?? uuidv7(),
    name: input.name,
    icon: input.icon ?? null,
    color: input.color ?? 'gray',
    summary: input.summary ?? '',
    status,
    priority: input.priority ?? 0,
    leadId: optionalId(ctx, 'lead') ?? null,
    leadTeamId: teamId,
    startDate,
    targetDate,
    ...projectStatusTimestamps(status, ctx.now(), { completedAt: null, canceledAt: null }),
    archivedAt: null,
    deletedAt: null,
    deletedById: null,
    creatorId: creatorOf(ctx),
  });
  await ctx.repo.insert('ProjectTeam', {
    id: projectTeamId(row.id, teamId),
    projectId: row.id,
    teamId,
  });
  await ctx.repo.insert('ProjectContent', {
    id: row.id,
    projectId: row.id,
    overview: EMPTY_DOC,
    version: 1,
  });
  emit(ctx, 'project.created', row.id);
  return projectOutput(row);
});

const get = handler(ops.projectGet, async (ctx) => {
  const detail = await projectDetail(ctx, projectIdOf(ctx));
  if (detail.deletedAt !== null) throw new SurfaceError('CONFLICT', PROJECT_DELETED);
  return detail;
});

const update = handler(ops.projectUpdate, async (ctx, input) => {
  const before = await lockProject(ctx, projectIdOf(ctx));
  const startDate = input.startDate === undefined ? before.startDate : input.startDate;
  const targetDate = input.targetDate === undefined ? before.targetDate : input.targetDate;
  checkDates(startDate, targetDate);
  const leadId = input.lead === null ? null : optionalId(ctx, 'lead');
  const row = await ctx.repo.update('Project', before.id, {
    ...(input.name === undefined ? {} : { name: input.name }),
    ...(input.icon === undefined ? {} : { icon: input.icon }),
    ...(input.color === undefined ? {} : { color: input.color }),
    ...(input.summary === undefined ? {} : { summary: input.summary }),
    ...(input.priority === undefined ? {} : { priority: input.priority }),
    ...(leadId === undefined ? {} : { leadId }),
    ...(input.startDate === undefined ? {} : { startDate }),
    ...(input.targetDate === undefined ? {} : { targetDate }),
    ...(input.status === undefined
      ? {}
      : {
          status: input.status,
          ...projectStatusTimestamps(input.status, ctx.now(), before),
          // A project that is open again leaves the archive.
          ...(input.status === 'completed' || input.status === 'canceled'
            ? {}
            : { archivedAt: null }),
        }),
  });
  emit(ctx, 'project.updated', row.id);
  return projectOutput(row);
});

const updateOverview = handler(ops.projectUpdateOverview, async (ctx, input) => {
  const overview = await descriptionInput(ctx, input.overview);
  const project = await lockProject(ctx, projectIdOf(ctx));
  const [content] = await ctx.tx
    .select({ version: projectContent.version, overview: projectContent.overview })
    .from(projectContent)
    .where(eq(projectContent.projectId, project.id));
  // Before the version check: a reload is what helps, and the message says so (SPEC-041 §4.5).
  overwriteGuard(ctx)(content?.overview);
  if ((content?.version ?? 1) !== input.baseVersion) {
    throw conflict('baseVersion', 'Someone else changed this overview. Reload it and try again.');
  }
  await ctx.repo.update('ProjectContent', project.id, { overview, version: input.baseVersion + 1 });
  await ctx.repo.update('Project', project.id, {});
  const before = isDocJson(content?.overview) ? content.overview : undefined;
  const mentions = await mentionFacts(
    { userNames: (ids) => userNames(ctx, ids) },
    overview,
    before,
  );
  ctx.emit({
    type: 'project.updated',
    subject: { type: 'project', id: project.id },
    data: mentions.data,
  });
  return projectDetail(ctx, project.id);
});

const addTeam = handler(ops.projectAddTeam, async (ctx, input) => {
  const project = await lockProject(ctx, projectIdOf(ctx));
  const teamId = resolved(ctx.refs['team'], 'team').id;
  const [team] = await ctx.tx
    .select({ id: teams.id, private: teams.private })
    .from(teams)
    .where(eq(teams.id, teamId))
    .for('share');
  if (team === undefined) throw conflict('team', 'That team was deleted. Choose another team.');
  const taking = await participating(ctx, project.id);
  const decision = addProjectTeam({ leadTeamId: project.leadTeamId, teams: taking }, team, {
    confirmPublic: input.confirmPublic ?? false,
  });
  if (!decision.ok) {
    const owner = taking.find((t) => t.id === project.leadTeamId);
    throw decision.reason === 'confirmPublic'
      ? invalid('confirmPublic', PROJECT_MESSAGES.confirmPublic)
      : invalid('team', PROJECT_MESSAGES.privateProject(owner?.name ?? 'another team'));
  }
  if (decision.change === 'add') {
    if (decision.leadTeamId !== project.leadTeamId) {
      // The groups of the project and its rows come from the lead team, so each is logged again.
      await ctx.repo.update('Project', project.id, { leadTeamId: decision.leadTeamId });
      const members = await ctx.tx.execute<{ id: string }>(
        sql`SELECT id FROM project_members WHERE project_id = ${project.id}::uuid ORDER BY id`,
      );
      for (const { id } of members.rows) await ctx.repo.update('ProjectMember', id, {});
      const milestones = await ctx.tx
        .select({ id: projectMilestones.id })
        .from(projectMilestones)
        .where(eq(projectMilestones.projectId, project.id))
        .orderBy(asc(projectMilestones.id));
      for (const { id } of milestones) await ctx.repo.update('ProjectMilestone', id, {});
      await ctx.repo.update('ProjectContent', project.id, {});
      // SPEC-043 §5.1: its documents, their bodies and its links follow the new groups.
      await rewriteProjectDocuments(documentEnv(ctx), project.id);
    }
    await ctx.repo.insert('ProjectTeam', {
      id: projectTeamId(project.id, teamId),
      projectId: project.id,
      teamId,
    });
    emit(ctx, 'project.updated', project.id);
  }
  return projectDetail(ctx, project.id);
});

const removeTeam = handler(ops.projectRemoveTeam, async (ctx) => {
  const project = await lockProject(ctx, projectIdOf(ctx));
  const teamId = resolved(ctx.refs['team'], 'team').id;
  const [counts] = await ctx.tx
    .select({ all: sql<number>`count(*)::int` })
    .from(issues)
    .where(and(eq(issues.projectId, project.id), eq(issues.teamId, teamId)));
  const [seen] = await ctx.tx
    .select({ visible: sql<number>`count(*)::int` })
    .from(issues)
    .where(
      and(
        eq(issues.projectId, project.id),
        eq(issues.teamId, teamId),
        visibleTo(ctx.actor, issues.syncGroups, issues.teamId),
      ),
    );
  const taking = await participating(ctx, project.id);
  const decision = removeProjectTeam(
    { leadTeamId: project.leadTeamId, teams: taking },
    teamId,
    (counts?.all ?? 0) > 0,
  );
  if (!decision.ok) {
    throw invalid(
      'team',
      decision.reason === 'hasIssues'
        ? PROJECT_MESSAGES.hasIssues(seen?.visible ?? 0)
        : PROJECT_MESSAGES[decision.reason],
    );
  }
  if (decision.change === 'remove') {
    if (decision.leadTeamId !== project.leadTeamId) {
      await ctx.repo.update('Project', project.id, { leadTeamId: decision.leadTeamId });
    }
    await ctx.repo.deleteWhere('ProjectTeam', 'id', [projectTeamId(project.id, teamId)]);
    emit(ctx, 'project.updated', project.id);
  }
  return projectDetail(ctx, project.id);
});

const addMember = handler(ops.projectAddMember, async (ctx) => {
  const project = await lockProject(ctx, projectIdOf(ctx));
  const userId = resolved(ctx.refs['user'], 'user').id;
  const [lead] = await ctx.tx
    .select({ private: teams.private })
    .from(teams)
    .where(eq(teams.id, project.leadTeamId));
  if (lead?.private) {
    const { rows } = await ctx.tx.execute(
      sql`SELECT 1 FROM team_members WHERE team_id = ${project.leadTeamId}::uuid AND user_id = ${userId}::uuid`,
    );
    if (rows.length === 0)
      throw invalid('user', 'This project is private. Add them to its team first.');
  }
  const id = projectMemberId(project.id, userId);
  const { rows } = await ctx.tx.execute(sql`SELECT 1 FROM project_members WHERE id = ${id}::uuid`);
  if (rows.length === 0) {
    await ctx.repo.insert('ProjectMember', { id, projectId: project.id, userId });
    emit(ctx, 'project.updated', project.id);
  }
  return projectDetail(ctx, project.id);
});

const removeMember = handler(ops.projectRemoveMember, async (ctx) => {
  const project = await lockProject(ctx, projectIdOf(ctx));
  const id = projectMemberId(project.id, resolved(ctx.refs['user'], 'user').id);
  const deleted = await ctx.repo.deleteWhere('ProjectMember', 'id', [id]);
  if (deleted.length > 0) emit(ctx, 'project.updated', project.id);
  return projectDetail(ctx, project.id);
});

const remove = handler(ops.projectDelete, async (ctx) => {
  const before = await lockProject(ctx, projectIdOf(ctx), { allowDeleted: true });
  if (before.deletedAt !== null) return projectOutput(before);
  const row = await ctx.repo.update('Project', before.id, {
    deletedAt: ctx.now(),
    deletedById: ctx.actor.userId ?? null,
  });
  emit(ctx, 'project.deleted', row.id);
  return projectOutput(row);
});

const restore = handler(ops.projectRestore, async (ctx) => {
  const before = await lockProject(ctx, projectIdOf(ctx), { allowDeleted: true });
  if (before.deletedAt === null) return projectOutput(before);
  const row = await ctx.repo.update('Project', before.id, { deletedAt: null, deletedById: null });
  emit(ctx, 'project.restored', row.id);
  return projectOutput(row);
});

// SPEC-033 §4, AC-10: the system's half of a project's life. Due is decided again under the lock.
const expire = handler(ops.projectExpire, async (ctx) => {
  const project = await lockProject(ctx, projectIdOf(ctx), { allowDeleted: true });
  const now = ctx.now();
  if (project.deletedAt !== null) {
    if (project.deletedAt.getTime() + RETENTION_HOURS * 3_600_000 > now.getTime()) {
      return { outcome: 'none' as const };
    }
    const idsOf = async (
      table:
        | typeof projectMilestones
        | typeof projectMembers
        | typeof projectTeams
        | typeof projectContent,
    ) =>
      (
        await ctx.tx
          .select({ id: table.id })
          .from(table)
          .where(eq(table.projectId, project.id))
          .orderBy(asc(table.id))
      ).map((row) => row.id);
    const teamRows = await idsOf(projectTeams);
    // Read before the rows go: the audit entry's teams decide who may see it (SPEC-071 §5).
    const projectTeamIds = (
      await ctx.tx
        .select({ teamId: projectTeams.teamId })
        .from(projectTeams)
        .where(eq(projectTeams.projectId, project.id))
    ).map((row) => row.teamId);
    const milestones = await idsOf(projectMilestones);
    const held = await ctx.tx
      .select({ id: issues.id })
      .from(issues)
      .where(eq(issues.projectId, project.id))
      .orderBy(asc(issues.id))
      .for('no key update');
    if (held.length > 0) {
      await ctx.repo.updateWhere(
        'Issue',
        held.map((row) => row.id),
        { projectId: null, projectMilestoneId: null },
        { touchUpdatedAt: false },
      );
    }
    // Logged deletes: the foreign keys would cascade, but clients would never hear of it (rule 2).
    // Documents, links and the overview's files go first (SPEC-043 §4.3).
    await purgeProjectDocuments(documentEnv(ctx), project.id);
    await ctx.repo.deleteWhere('ProjectMilestone', 'id', milestones);
    await ctx.repo.deleteWhere('ProjectMember', 'id', await idsOf(projectMembers));
    await ctx.repo.deleteWhere('ProjectContent', 'id', await idsOf(projectContent));
    await ctx.repo.deleteWhere('ProjectTeam', 'id', teamRows);
    // Favorites have no foreign key: their rows go with a logged delete (SPEC-034 §4).
    await ctx.repo.deleteWhere('Favorite', 'projectId', [project.id]);
    await ctx.repo.deleteWhere('Notification', 'projectId', [project.id]);
    await ctx.repo.deleteWhere('Project', 'id', [project.id]);
    emit(ctx, 'project.purged', project.id);
    ctx.audit(
      'project.purged',
      { projectId: project.id, teamIds: [project.leadTeamId, ...projectTeamIds] },
      'project purged',
    );
    return { outcome: 'purged' as const };
  }
  const closedAt = project.completedAt ?? project.canceledAt;
  if (project.archivedAt !== null || closedAt === null) return { outcome: 'none' as const };
  const [team] = await ctx.tx
    .select({ months: teams.autoArchiveMonths })
    .from(teams)
    .where(eq(teams.id, project.leadTeamId));
  if (team === undefined) return { outcome: 'none' as const };
  const due = new Date(Math.max(closedAt.getTime(), project.updatedAt.getTime()));
  due.setUTCMonth(due.getUTCMonth() + team.months);
  if (due.getTime() > now.getTime()) return { outcome: 'none' as const };
  await ctx.repo.update('Project', project.id, { archivedAt: now });
  emit(ctx, 'project.archived', project.id);
  return { outcome: 'archived' as const };
});

const progress = handler(ops.projectProgress, async (ctx) => {
  const id = projectIdOf(ctx);
  const rows = await ctx.tx
    .select({
      estimate: issues.estimate,
      milestoneId: issues.projectMilestoneId,
      category: workflowStatuses.category,
      createdAt: issues.createdAt,
      startedAt: issues.startedAt,
      completedAt: issues.completedAt,
      canceledAt: issues.canceledAt,
      estimateScale: teams.estimateScale,
      estimateCountUnestimatedAsOne: teams.estimateCountUnestimatedAsOne,
    })
    .from(issues)
    .innerJoin(workflowStatuses, eq(workflowStatuses.id, issues.statusId))
    .innerJoin(teams, eq(teams.id, issues.teamId))
    .where(
      and(
        eq(issues.projectId, id),
        isNull(issues.deletedAt),
        visibleTo(ctx.actor, issues.syncGroups, issues.teamId),
      ),
    );
  // Triage issues are no part of the totals or the graph (SPEC-042 §4.6).
  const counted = rows.flatMap((row) =>
    isStatusCategory(row.category) && row.category !== 'triage'
      ? [{ ...row, category: row.category, points: issuePoints(row.estimate, row) }]
      : [],
  );
  const totals = computeProgress(counted);
  const spans: ProgressSpan[] = counted.map((row) => ({
    points: row.points,
    addedAt: row.createdAt.getTime(),
    removedAt: null,
    startedAt: row.startedAt?.getTime() ?? null,
    completedAt: row.completedAt?.getTime() ?? null,
    canceledAt:
      row.category === 'duplicate' ? row.createdAt.getTime() : (row.canceledAt?.getTime() ?? null),
  }));
  const week = 7 * 86_400_000;
  const now = ctx.now().getTime();
  const first = spans.reduce((min, s) => Math.min(min, s.addedAt), now);
  // At most two years of weekly points, always ending now.
  const instants: number[] = [];
  for (let at = now; at >= first && instants.length < 104; at -= week) instants.unshift(at);
  return {
    overall: totals.overall,
    milestones: [...totals.milestones].map(([milestoneId, t]) => ({ id: milestoneId, totals: t })),
    series:
      spans.length === 0
        ? []
        : progressSeries(spans, instants).map((p) => ({
            at: new Date(p.at).toISOString(),
            totals: p.totals,
          })),
  };
});

const createMilestone = handler(ops.milestoneCreate, async (ctx, input) => {
  const project = await lockProject(ctx, projectIdOf(ctx));
  const [last] = await ctx.tx
    .select({ key: projectMilestones.sortOrder })
    .from(projectMilestones)
    .where(eq(projectMilestones.projectId, project.id))
    .orderBy(desc(projectMilestones.sortOrder))
    .limit(1);
  const row = await ctx.repo.insert('ProjectMilestone', {
    id: input.id ?? uuidv7(),
    projectId: project.id,
    name: input.name,
    description: input.description ?? '',
    targetDate: input.targetDate ?? null,
    sortOrder: fractionalKeyBetween(last?.key ?? null, null),
  });
  emit(ctx, 'project.updated', project.id);
  return milestoneOutput(row);
});

/** Locks the milestone's project, then the milestone (the lock order), and returns both ids. */
async function lockMilestone(ctx: HandlerContext) {
  const ref = resolved(ctx.refs['milestone'], 'milestone');
  const projectId = ref['projectId'];
  if (typeof projectId !== 'string') throw new Error('Milestone reference is missing projectId');
  const project = await lockProject(ctx, projectId);
  const siblings = await ctx.tx
    .select()
    .from(projectMilestones)
    .where(eq(projectMilestones.projectId, project.id))
    .orderBy(asc(projectMilestones.sortOrder), asc(projectMilestones.id))
    .for('no key update');
  const row = siblings.find((m) => m.id === ref.id);
  if (row === undefined) throw conflict('milestone', 'That milestone was deleted.');
  return { project, row, siblings };
}

const updateMilestone = handler(ops.milestoneUpdate, async (ctx, input) => {
  const { project, row, siblings } = await lockMilestone(ctx);
  let sortOrder: string | undefined;
  if (input.after !== undefined && optionalId(ctx, 'after') !== row.id) {
    const rest = siblings.filter((m) => m.id !== row.id);
    const after =
      input.after === null ? -1 : rest.findIndex((m) => m.id === optionalId(ctx, 'after'));
    if (input.after !== null && after < 0)
      throw invalid('after', 'Pick a milestone of the same project.');
    sortOrder = fractionalKeyBetween(
      rest[after]?.sortOrder ?? null,
      rest[after + 1]?.sortOrder ?? null,
    );
  }
  const updated = await ctx.repo.update('ProjectMilestone', row.id, {
    ...(input.name === undefined ? {} : { name: input.name }),
    ...(input.description === undefined ? {} : { description: input.description }),
    ...(input.targetDate === undefined ? {} : { targetDate: input.targetDate }),
    ...(sortOrder === undefined ? {} : { sortOrder }),
  });
  emit(ctx, 'project.updated', project.id);
  return milestoneOutput(updated);
});

const deleteMilestone = handler(ops.milestoneDelete, async (ctx) => {
  const { project, row } = await lockMilestone(ctx);
  const held = await ctx.tx
    .select({ id: issues.id })
    .from(issues)
    .where(eq(issues.projectMilestoneId, row.id))
    .orderBy(asc(issues.id))
    .for('update');
  if (held.length > 0) {
    // Logged updates, so clients see the field clear (SPEC-033 §6).
    await ctx.repo.updateWhere(
      'Issue',
      held.map((i) => i.id),
      { projectMilestoneId: null },
      { touchUpdatedAt: false },
    );
  }
  await ctx.repo.deleteWhere('ProjectMilestone', 'id', [row.id]);
  emit(ctx, 'project.updated', project.id);
  return { id: row.id };
});

export const PROJECT_HANDLERS = [
  create,
  list,
  get,
  progress,
  update,
  updateOverview,
  addTeam,
  removeTeam,
  addMember,
  removeMember,
  createMilestone,
  updateMilestone,
  deleteMilestone,
  remove,
  restore,
  expire,
] as const;
