/** `TemplateAccess` over the operation's Postgres transaction. */
import { readTemplateData, type ResolvedRef } from '@surface/domain';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  issues,
  labels,
  projects,
  teamMemberships,
  teams,
  templates,
  workflowStatuses,
} from '../../db/schema/index.js';
import type { HandlerContext } from '../../executor/context.js';
import { visibleTo } from '../../executor/list.js';
import { mentionLabels } from '../../mentions/lookups.js';
import { templateOutput, type TemplateAccess, type TemplateRow } from './core.js';

export function templateAccess(ctx: HandlerContext): TemplateAccess {
  const { tx } = ctx;
  return {
    async lockTeam(teamId) {
      const [row] = await tx.select().from(teams).where(eq(teams.id, teamId)).for('no key update');
      return (
        row && {
          id: row.id,
          key: row.key,
          private: row.private,
          estimate: {
            scale: row.estimateScale,
            extended: row.estimateExtended,
            allowZero: row.estimateAllowZero,
          },
        }
      );
    },
    teamTemplates: (teamId) =>
      tx
        .select({ id: templates.id, name: templates.name })
        .from(templates)
        .where(eq(templates.teamId, teamId)),
    async lockTemplate(id) {
      const [row] = await tx.select().from(templates).where(eq(templates.id, id)).for('update');
      return row;
    },
    async status(id) {
      const [row] = await tx
        .select({
          teamId: workflowStatuses.teamId,
          category: workflowStatuses.category,
          archivedAt: workflowStatuses.archivedAt,
        })
        .from(workflowStatuses)
        .where(eq(workflowStatuses.id, id));
      return (
        row && { teamId: row.teamId, category: row.category, archived: row.archivedAt !== null }
      );
    },
    async labels(ids) {
      const rows = await tx
        .select()
        .from(labels)
        .where(inArray(labels.id, [...ids]));
      const parents = rows.flatMap((r) => (r.parentId === null ? [] : [r.parentId]));
      const groups =
        parents.length === 0
          ? []
          : await tx.select().from(labels).where(inArray(labels.id, parents));
      return rows.map((row) => ({
        id: row.id,
        teamId: row.teamId,
        isGroup: row.isGroup,
        parentId: row.parentId,
        archived: row.archivedAt !== null,
        groupExclusive: groups.find((g) => g.id === row.parentId)?.exclusive === true,
      }));
    },
    async isMember(teamId, userId) {
      const [row] = await tx
        .select({ userId: teamMemberships.userId })
        .from(teamMemberships)
        .where(and(eq(teamMemberships.teamId, teamId), eq(teamMemberships.userId, userId)))
        .limit(1);
      return row !== undefined;
    },
    async mentionHome(kind, id) {
      const [row] =
        kind === 'issue'
          ? await tx
              .select({ teamId: issues.teamId, private: teams.private })
              .from(issues)
              .innerJoin(teams, eq(teams.id, issues.teamId))
              .where(
                and(
                  eq(issues.id, id),
                  isNull(issues.deletedAt),
                  visibleTo(ctx.actor, issues.syncGroups, issues.teamId),
                ),
              )
          : await tx
              .select({ teamId: projects.leadTeamId, private: teams.private })
              .from(projects)
              .innerJoin(teams, eq(teams.id, projects.leadTeamId))
              .where(
                and(
                  eq(projects.id, id),
                  isNull(projects.deletedAt),
                  visibleTo(ctx.actor, projects.syncGroups, projects.leadTeamId),
                ),
              );
      return row;
    },
    async project(id) {
      const [row] = await tx
        .select({
          leadTeamId: projects.leadTeamId,
          leadPrivate: teams.private,
          deletedAt: projects.deletedAt,
        })
        .from(projects)
        .innerJoin(teams, eq(teams.id, projects.leadTeamId))
        .where(eq(projects.id, id));
      return (
        row && {
          leadTeamId: row.leadTeamId,
          leadPrivate: row.leadPrivate,
          deleted: row.deletedAt !== null,
        }
      );
    },
  };
}

/** Outputs of rows the actor may see, with projects they can't see read as none. */
export async function templateOutputs(ctx: HandlerContext, rows: readonly TemplateRow[]) {
  const ids = [...new Set(rows.flatMap((row) => readTemplateData(row.data).projectId ?? []))];
  const visible =
    ids.length === 0
      ? []
      : await ctx.tx
          .select({ id: projects.id })
          .from(projects)
          .where(
            and(
              sql`${projects.id} = ANY(${sql.param(ids)}::uuid[])`,
              visibleTo(ctx.actor, projects.syncGroups, projects.leadTeamId),
            ),
          );
  const seen = new Set(visible.map((p) => p.id));
  const label = await mentionLabels(
    ctx,
    rows.flatMap((row) => readTemplateData(row.data).description ?? []),
  );
  return rows.map((row) => templateOutput(row, seen, label));
}

/** The id of a resolved reference field, or null when absent. */
export function refId(ref: ResolvedRef | undefined): string | null {
  return ref !== undefined && 'id' in ref ? ref.id : null;
}
