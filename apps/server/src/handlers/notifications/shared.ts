/**
 * What the Inbox handlers share (SPEC-040 §5.3; PLAN-040 S4): every one of them acts on the actor's
 * own rows, and a key limited to some teams reaches only rows whose record it sees.
 */
import { keyTeamLimit, visibleGroups } from '@surface/domain';
import { and, arrayOverlaps, eq, exists, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import {
  documents,
  issues,
  notifications,
  projects,
  projectTeams,
} from '../../db/schema/index.js';
import type { HandlerContext } from '../../executor/context.js';
import { SurfaceError } from '../../executor/errors.js';
import { visibleTo } from '../../executor/list.js';
import { inLiveProject, visibleDocuments } from '../documents/access.js';

export function inboxOwner(ctx: HandlerContext): string {
  const userId = ctx.actor.userId;
  if (userId === undefined) {
    throw new SurfaceError('FORBIDDEN', 'An inbox belongs to a user. The system actor has none.');
  }
  return userId;
}

/**
 * The row's issue, project or document is live and the actor can see it, in SQL.
 */
export function recordVisible(ctx: HandlerContext): SQL | undefined {
  const { actor, tx } = ctx;
  const limit = keyTeamLimit(actor);
  const issue = exists(
    tx
      .select({ one: sql`1` })
      .from(issues)
      .where(
        and(
          eq(issues.id, notifications.issueId),
          isNull(issues.deletedAt),
          visibleTo(actor, issues.syncGroups, issues.teamId),
        ),
      ),
  );
  // SPEC-033 §5.4: a limited key sees a project only through a team of its own.
  const project = exists(
    tx
      .select({ one: sql`1` })
      .from(projects)
      .where(
        and(
          eq(projects.id, notifications.projectId),
          isNull(projects.deletedAt),
          actor.kind === 'system'
            ? undefined
            : arrayOverlaps(projects.syncGroups, [...visibleGroups(actor)]),
          limit === null
            ? undefined
            : exists(
                tx
                  .select({ one: sql`1` })
                  .from(projectTeams)
                  .where(
                    and(
                      eq(projectTeams.projectId, projects.id),
                      inArray(projectTeams.teamId, [...limit]),
                    ),
                  ),
              ),
        ),
      ),
  );
  // SPEC-043 §6.1: a deleted document, or one of a deleted project, hides its rows.
  const document = exists(
    tx
      .select({ one: sql`1` })
      .from(documents)
      .where(
        and(
          eq(documents.id, notifications.documentId),
          isNull(documents.deletedAt),
          inLiveProject,
          visibleDocuments(ctx),
        ),
      ),
  );
  return or(issue, project, document);
}

/** The actor's own rows an action may touch. */
export function reachableRows(ctx: HandlerContext): SQL | undefined {
  return and(
    eq(notifications.userId, inboxOwner(ctx)),
    keyTeamLimit(ctx.actor) === null ? undefined : recordVisible(ctx),
  );
}

/** The ids of the actor's rows that match, locked in id order for the write that follows. */
export async function lockRows(ctx: HandlerContext, where: SQL | undefined): Promise<string[]> {
  const rows = await ctx.tx
    .select({ id: notifications.id })
    .from(notifications)
    .where(and(reachableRows(ctx), where))
    .orderBy(notifications.id)
    .for('update');
  return rows.map((row) => row.id);
}

export const idIn = (ids: readonly string[]): SQL => inArray(notifications.id, [...ids]);

/** Not snoozed at `now`. */
export const awake = (now: Date): SQL =>
  sql`(${notifications.snoozedUntil} IS NULL OR ${notifications.snoozedUntil} <= ${now.toISOString()}::timestamptz)`;
