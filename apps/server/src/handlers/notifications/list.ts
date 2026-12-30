/**
 * `notification.list` (SPEC-040 §6; PLAN-040 S4). The record's visibility is joined in SQL, so a
 * row the actor can't see is neither returned nor paged over.
 */
import type { NotificationEntry } from '@surface/domain';
import { notificationList } from '@surface/operations';
import { and, asc, desc, eq, gt, inArray, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { issues, notifications, projects, users } from '../../db/schema/index.js';
import { handler, type HandlerContext } from '../../executor/context.js';
import { SurfaceError } from '../../executor/errors.js';
import { documentSummaries } from '../documents/access.js';
import { issueOutputsWithoutReactions } from '../issues/access.js';
import { awake, idIn, inboxOwner, recordVisible } from './shared.js';

const Cursor = z.tuple([z.iso.datetime(), z.uuid()]);

const encode = (at: Date, id: string): string =>
  Buffer.from(JSON.stringify([at.toISOString(), id])).toString('base64url');

function decode(cursor: string): [string, string] {
  try {
    return Cursor.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
  } catch {
    const message = 'This cursor is not from this list. Start again without it.';
    throw new SurfaceError('INVALID_INPUT', message, {
      issues: [{ path: ['cursor'], message }],
    });
  }
}

export default handler(notificationList, async (ctx, input) => {
  const userId = inboxOwner(ctx);
  const now = ctx.now();
  // `effectiveAt` (§4.5): the end of a past snooze, else the last event.
  const effective = sql<Date>`(CASE WHEN ${notifications.snoozedUntil} <= ${now.toISOString()}::timestamptz
    THEN ${notifications.snoozedUntil} ELSE ${notifications.lastEventAt} END)`;
  let after: SQL | undefined;
  if (input.cursor !== undefined) {
    const [at, id] = decode(input.cursor);
    const value = sql`${at}::timestamptz`;
    after = or(lt(effective, value), and(eq(effective, value), gt(notifications.id, id)));
  }
  const rows = await ctx.tx
    .select({ row: notifications, at: effective.mapWith(notifications.lastEventAt) })
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, userId),
        recordVisible(ctx),
        input.unread === true ? isNull(notifications.readAt) : undefined,
        input.notifications === undefined ? undefined : idIn(input.notifications),
        // Naming rows asks for them, snoozed or not.
        input.includeSnoozed === true || input.notifications !== undefined ? undefined : awake(now),
        after,
      ),
    )
    .orderBy(desc(effective), asc(notifications.id))
    .limit(input.limit + 1);
  const page = rows.slice(0, input.limit);
  const last = page.at(-1);
  return {
    nodes: await outputs(
      ctx,
      page.map((entry) => entry.row),
    ),
    pageInfo: {
      hasNextPage: rows.length > page.length,
      endCursor: last === undefined ? null : encode(last.at, last.row.id),
    },
  };
});

const present = (ids: readonly (string | null)[]): string[] => [
  ...new Set(ids.filter((id): id is string => id !== null)),
];

function documentRef(
  byId: Awaited<ReturnType<typeof documentSummaries>>,
  id: string | null,
): { id: string; title: string } | null {
  const found = id === null ? undefined : byId.get(id);
  return found === undefined ? null : { id: found.id, title: found.title };
}

async function outputs(ctx: HandlerContext, rows: (typeof notifications.$inferSelect)[]) {
  if (rows.length === 0) return [];
  const issueIds = present(rows.map((row) => row.issueId));
  const projectIds = present(rows.map((row) => row.projectId));
  const actorIds = present(rows.map((row) => row.actorId));
  // The rows passed `recordVisible`, so their records are the actor's to read.
  const issueRows =
    issueIds.length === 0
      ? []
      : await ctx.tx.select().from(issues).where(inArray(issues.id, issueIds));
  const summaries = new Map(
    (await issueOutputsWithoutReactions(ctx, issueRows)).map((issue) => [issue.id, issue]),
  );
  const projectRows =
    projectIds.length === 0
      ? []
      : await ctx.tx
          .select({ id: projects.id, name: projects.name })
          .from(projects)
          .where(inArray(projects.id, projectIds));
  const actorRows =
    actorIds.length === 0
      ? []
      : await ctx.tx
          .select({ id: users.id, name: users.name })
          .from(users)
          .where(inArray(users.id, actorIds));
  const byDocument = await documentSummaries(ctx, present(rows.map((row) => row.documentId)));
  const names = new Map(actorRows.map((user) => [user.id, user]));
  const byProject = new Map(projectRows.map((project) => [project.id, project]));
  const iso = (value: Date | null) => (value === null ? null : value.toISOString());
  return rows.map((row) => ({
    id: row.id,
    type: row.type,
    actor: row.actorId === null ? null : (names.get(row.actorId) ?? null),
    entries: row.entries satisfies NotificationEntry[],
    eventCount: row.eventCount,
    lastEventAt: row.lastEventAt.toISOString(),
    readAt: iso(row.readAt),
    snoozedUntil: iso(row.snoozedUntil),
    issue: row.issueId === null ? null : (summaries.get(row.issueId) ?? null),
    project: row.projectId === null ? null : (byProject.get(row.projectId) ?? null),
    document: documentRef(byDocument, row.documentId),
  }));
}
