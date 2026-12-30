/**
 * Project reads and locks shared by the project and milestone handlers (SPEC-033 §4, §5). Lock
 * order: project row, ProjectTeam rows, milestone row, then issue rows.
 */
import {
  EMPTY_DOC,
  projectDatesProblem,
  type DocNodeJSON,
  type ProjectTeamFacts,
} from '@surface/domain';
import { docToMarkdown } from '@surface/editor/schema';
import { mentionLabels } from '../../mentions/lookups.js';
import type { ProjectDetailSchema } from '@surface/operations';
import { and, asc, eq } from 'drizzle-orm';
import type { z } from 'zod';
import {
  projectContent,
  projectMembers,
  projectMilestones,
  projects,
  projectTeams,
  teams,
  users,
} from '../../db/schema/index.js';
import type { HandlerContext } from '../../executor/context.js';
import { projectResources } from '../documents/access.js';
import { SurfaceError } from '../../executor/errors.js';
import { visibleTo } from '../../executor/list.js';
import type { ModelRow } from '../../sync/models.js';

export type ProjectRow = ModelRow<'Project'>;

export function invalid(field: string, message: string): SurfaceError {
  return new SurfaceError('INVALID_INPUT', message, { issues: [{ path: [field], message }] });
}
export function conflict(field: string, message: string): SurfaceError {
  return new SurfaceError('CONFLICT', message, { issues: [{ path: [field], message }] });
}

export const PROJECT_DELETED = 'This project is deleted. Restore it first.';

/** The project row `FOR NO KEY UPDATE`; a deleted one is `CONFLICT` unless `allowDeleted`. */
export async function lockProject(
  ctx: HandlerContext,
  id: string,
  options: { readonly allowDeleted?: boolean } = {},
) {
  const [row] = await ctx.tx
    .select()
    .from(projects)
    .where(eq(projects.id, id))
    .for('no key update');
  if (row === undefined) throw conflict('project', 'This project was deleted for good.');
  if (row.deletedAt !== null && !options.allowDeleted) throw conflict('project', PROJECT_DELETED);
  return row;
}

/** Every participating team, oldest first, the ones the caller can't see included. */
export async function participating(
  ctx: Pick<HandlerContext, 'tx'>,
  projectId: string,
): Promise<readonly (ProjectTeamFacts & { readonly name: string })[]> {
  return ctx.tx
    .select({ id: teams.id, private: teams.private, name: teams.name })
    .from(projectTeams)
    .innerJoin(teams, eq(teams.id, projectTeams.teamId))
    .where(eq(projectTeams.projectId, projectId))
    .orderBy(asc(projectTeams.createdAt), asc(projectTeams.id));
}

export function checkDates(startDate: string | null, targetDate: string | null): void {
  const problem = projectDatesProblem(startDate, targetDate);
  if (problem !== undefined) throw invalid('targetDate', problem);
}

const iso = (value: Date | null) => value?.toISOString() ?? null;

export function projectOutput(row: ProjectRow) {
  return {
    id: row.id,
    name: row.name,
    icon: row.icon,
    color: row.color,
    summary: row.summary,
    status: row.status,
    priority: row.priority,
    leadId: row.leadId,
    leadTeamId: row.leadTeamId,
    startDate: row.startDate,
    targetDate: row.targetDate,
    completedAt: iso(row.completedAt),
    canceledAt: iso(row.canceledAt),
    archivedAt: iso(row.archivedAt),
    deletedAt: iso(row.deletedAt),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function milestoneOutput(row: ModelRow<'ProjectMilestone'>) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    targetDate: row.targetDate,
    sortOrder: row.sortOrder,
  };
}

function isDoc(value: unknown): value is DocNodeJSON {
  return typeof value === 'object' && value !== null && 'type' in value && value.type === 'doc';
}

/** `project.get`'s output, as the actor sees it. */
export async function projectDetail(
  ctx: HandlerContext,
  id: string,
): Promise<z.input<typeof ProjectDetailSchema>> {
  const { tx } = ctx;
  const [row] = await tx.select().from(projects).where(eq(projects.id, id));
  if (row === undefined) throw conflict('project', 'This project was deleted for good.');
  const teamRows = await tx
    .select({ id: teams.id, key: teams.key, name: teams.name })
    .from(projectTeams)
    .innerJoin(teams, eq(teams.id, projectTeams.teamId))
    .where(
      and(
        eq(projectTeams.projectId, id),
        visibleTo(ctx.actor, projectTeams.syncGroups, projectTeams.teamId),
      ),
    )
    .orderBy(asc(teams.key));
  const members = await tx
    .select({ id: users.id, name: users.name })
    .from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .where(eq(projectMembers.projectId, id))
    .orderBy(asc(users.name));
  const milestones = await tx
    .select()
    .from(projectMilestones)
    .where(eq(projectMilestones.projectId, id))
    .orderBy(asc(projectMilestones.sortOrder), asc(projectMilestones.id));
  const [content] = await tx.select().from(projectContent).where(eq(projectContent.projectId, id));
  const overview = content !== undefined && isDoc(content.overview) ? content.overview : EMPTY_DOC;
  return {
    ...projectOutput(row),
    teams: teamRows,
    members,
    milestones: milestones.map(milestoneOutput),
    overview: {
      markdown: docToMarkdown(overview, await mentionLabels(ctx, [overview])),
      json: { ...overview },
    },
    version: content?.version ?? 1,
    ...(await projectResources(ctx, id)),
  };
}
