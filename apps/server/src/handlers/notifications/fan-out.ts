/**
 * `notification.fanOut` (SPEC-040 §4.4, §5.2; PLAN-040 S3). One transaction per event, in the lock
 * order outbox row → team → issue (or project) → notification rows. `notified_at` makes a second
 * run do nothing. Visibility is read now, under the locks, not when the event happened. The record
 * is locked `FOR NO KEY UPDATE`, so its events run one at a time: two would both insert a user's row.
 */
import {
  addEntry,
  canNotify,
  closingStatusOf,
  triageOutcomeOf,
  type NotificationContent,
  type NotificationEntry,
  type NotificationType,
  type NotifiableEvent,
} from '@surface/domain';
import { notificationFanOut } from '@surface/operations';
import { and, asc, eq, inArray } from 'drizzle-orm';
import {
  comments,
  eventOutbox,
  issues,
  notifications,
  projects,
  teams,
  workflowStatuses,
} from '../../db/schema/index.js';
import { uuidv7 } from '../../db/uuidv7.js';
import { handler, type HandlerContext } from '../../executor/context.js';
import { SurfaceError } from '../../executor/errors.js';
import { recipients, type NotifiedRecord } from './recipients.js';

type Row = typeof eventOutbox.$inferSelect;

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

const text = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

const moved = () => new SurfaceError('CONFLICT', 'The record moved to another team. Try again.');

async function lockIssue(ctx: HandlerContext, id: string): Promise<NotifiedRecord | undefined> {
  const { tx } = ctx;
  const [before] = await tx.select({ teamId: issues.teamId }).from(issues).where(eq(issues.id, id));
  if (before === undefined) return undefined;
  const [team] = await tx
    .select({ private: teams.private })
    .from(teams)
    .where(eq(teams.id, before.teamId))
    .for('share');
  const [issue] = await tx
    .select({
      teamId: issues.teamId,
      creatorId: issues.creatorId,
      assigneeId: issues.assigneeId,
      deletedAt: issues.deletedAt,
    })
    .from(issues)
    .where(eq(issues.id, id))
    .for('no key update');
  if (issue === undefined || team === undefined || issue.deletedAt !== null) return undefined;
  if (issue.teamId !== before.teamId) throw moved();
  return {
    kind: 'issue',
    id,
    teamId: issue.teamId,
    privateTeam: team.private,
    creatorId: issue.creatorId,
    assigneeId: issue.assigneeId,
  };
}

async function lockProject(ctx: HandlerContext, id: string): Promise<NotifiedRecord | undefined> {
  const { tx } = ctx;
  const [before] = await tx
    .select({ teamId: projects.leadTeamId })
    .from(projects)
    .where(eq(projects.id, id));
  if (before === undefined) return undefined;
  await tx.select({ id: teams.id }).from(teams).where(eq(teams.id, before.teamId)).for('share');
  const [project] = await tx
    .select({
      teamId: projects.leadTeamId,
      syncGroups: projects.syncGroups,
      deletedAt: projects.deletedAt,
    })
    .from(projects)
    .where(eq(projects.id, id))
    .for('no key update');
  if (project === undefined || project.deletedAt !== null) return undefined;
  if (project.teamId !== before.teamId) throw moved();
  return { kind: 'project', id, syncGroups: project.syncGroups };
}

/** The comment the event is about, and the issue or project it sits on. */
function subjectOf(row: Row) {
  const subject = record(row.subject);
  const type = text(subject['type']);
  const id = text(subject['id']);
  if (type === 'comment') {
    return { commentId: id, issueId: text(record(row.data)['issueId']), projectId: undefined };
  }
  return {
    commentId: undefined,
    issueId: type === 'issue' ? id : undefined,
    // A document has no table yet (SPEC-043): its events notify nobody.
    projectId: type === 'project' ? id : undefined,
  };
}

/** The status an entry names: the one the issue closed into. */
async function closedInto(ctx: HandlerContext, event: NotifiableEvent): Promise<string | null> {
  const status = record(record(event.changes)['statusId']);
  const ids = [status['from'], status['to']].filter((id): id is string => typeof id === 'string');
  if (ids.length === 0) return null;
  const rows = await ctx.tx
    .select({ id: workflowStatuses.id, category: workflowStatuses.category })
    .from(workflowStatuses)
    .where(inArray(workflowStatuses.id, ids));
  const categories = new Map(rows.map((row) => [row.id, row.category]));
  return closingStatusOf(event, (id) => categories.get(id)) ?? null;
}

const contentOf = (row: typeof notifications.$inferSelect): NotificationContent => ({
  type: row.type,
  actorId: row.actorId,
  commentId: row.commentId,
  entries: row.entries,
  eventCount: row.eventCount,
  lastEventAt: row.lastEventAt.toISOString(),
  readAt: row.readAt?.toISOString() ?? null,
  snoozedUntil: row.snoozedUntil?.toISOString() ?? null,
});

const stored = (content: NotificationContent) => ({
  type: content.type,
  actorId: content.actorId,
  commentId: content.commentId,
  entries: [...content.entries],
  eventCount: content.eventCount,
  lastEventAt: new Date(content.lastEventAt),
  readAt: content.readAt === null ? null : new Date(content.readAt),
  snoozedUntil: content.snoozedUntil === null ? null : new Date(content.snoozedUntil),
});

/** Writes each recipient's row, ascending by user id, and answers how many changed (§4.4). */
async function write(
  ctx: HandlerContext,
  about: NotifiedRecord,
  users: readonly (readonly [string, NotificationType])[],
  entry: Omit<NotificationEntry, 'type'>,
): Promise<number> {
  if (users.length === 0) return 0;
  const groupKey = `${about.kind}:${about.id}`;
  const rows = await ctx.tx
    .select()
    .from(notifications)
    .where(
      and(
        eq(notifications.groupKey, groupKey),
        inArray(
          notifications.userId,
          users.map(([userId]) => userId),
        ),
      ),
    )
    .orderBy(asc(notifications.userId))
    .for('update');
  const byUser = new Map(rows.map((row) => [row.userId, row]));
  let written = 0;
  for (const [userId, type] of users) {
    const row = byUser.get(userId);
    const next = addEntry(row && contentOf(row), { ...entry, type });
    if (next === undefined) continue;
    if (row === undefined) {
      await ctx.repo.insert('Notification', {
        id: uuidv7(),
        userId,
        groupKey,
        issueId: about.kind === 'issue' ? about.id : null,
        projectId: about.kind === 'project' ? about.id : null,
        documentId: null,
        ...stored(next),
      });
    } else {
      await ctx.repo.update('Notification', row.id, stored(next));
    }
    written += 1;
  }
  return written;
}

async function notify(ctx: HandlerContext, row: Row): Promise<number> {
  const event: NotifiableEvent = { type: row.type, changes: row.changes, data: row.data };
  if (!canNotify(event)) return 0;
  const { commentId, issueId, projectId } = subjectOf(row);
  const about =
    issueId !== undefined
      ? await lockIssue(ctx, issueId)
      : projectId !== undefined
        ? await lockProject(ctx, projectId)
        : undefined;
  if (about === undefined) return 0;
  if (commentId !== undefined) {
    const [comment] = await ctx.tx
      .select({ deletedAt: comments.deletedAt })
      .from(comments)
      .where(eq(comments.id, commentId));
    if (comment === undefined || comment.deletedAt !== null) return 0;
  }
  const actorId = text(record(row.actor)['userId']) ?? null;
  const users = await recipients(ctx, event, about, actorId);
  return write(ctx, about, users, {
    actorId,
    commentId: commentId ?? null,
    statusId: await closedInto(ctx, event),
    outcome: event.type === 'issue.triaged' ? triageOutcomeOf(event) : null,
    at: row.occurredAt.toISOString(),
  });
}

export default handler(notificationFanOut, async (ctx, input) => {
  const [row] = await ctx.tx
    .select()
    .from(eventOutbox)
    .where(eq(eventOutbox.id, input.event))
    .for('update');
  if (row === undefined || row.notifiedAt !== null) return { notified: 0 };
  const notified = await notify(ctx, row);
  await ctx.tx.update(eventOutbox).set({ notifiedAt: ctx.now() }).where(eq(eventOutbox.id, row.id));
  return { notified };
});
