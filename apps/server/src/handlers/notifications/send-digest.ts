/**
 * `notification.sendDigest` (SPEC-040 §6.1; PLAN-040 S8). One transaction per user: the user's
 * `notification_email_state` row is locked, so two servers can't both send, and the email is queued
 * on the same transaction that records the time, so a crash leaves neither or both. What the person
 * can see is read now, when sending, not when the notification was made.
 */
import {
  NOTIFICATION_CATEGORY,
  notificationSentence,
  readNotificationSettings,
  type NotificationEntry,
} from '@surface/domain';
import { notificationSendDigest } from '@surface/operations';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import {
  eventOutbox,
  issues,
  notificationEmailState,
  notifications,
  projects,
  teamMemberships,
  teams,
  userPreferences,
  users,
  workflowStatuses,
  workspace,
} from '../../db/schema/index.js';
import { handler, type HandlerContext } from '../../executor/context.js';
import { DIGEST_ITEM_LIMIT } from '../../mail/job.js';
import { awake } from './shared.js';

const MINUTE = 60_000;
/** A digest is due once the oldest row is this old, or an Urgent one is this old (§6.1). */
const DUE_AFTER = 60 * MINUTE;
const URGENT_DUE_AFTER = 5 * MINUTE;
const URGENT = 1;

type Row = typeof notifications.$inferSelect;

/** What a digest says about a row's record. */
interface Subject {
  readonly identifier?: string;
  readonly teamKey?: string;
  readonly title: string;
  readonly path: string;
  readonly urgent: boolean;
}

/**
 * The times of those `entries` that fan-out wrote after `since`: an event that reached the Inbox
 * after a digest covering its time, so no digest has seen it. Its row may keep an older
 * `effectiveAt` (§4.4), and after a read it holds that event alone.
 */
async function arrivedSince(
  { tx }: HandlerContext,
  entries: readonly NotificationEntry[],
  since: Date,
): Promise<Set<number>> {
  if (entries.length === 0) return new Set();
  const rows = await tx
    .select({ occurredAt: eventOutbox.occurredAt, notifiedAt: eventOutbox.notifiedAt })
    .from(eventOutbox)
    .where(
      inArray(
        eventOutbox.occurredAt,
        entries.map((entry) => new Date(entry.at)),
      ),
    );
  // Events of one operation share a time: if any was handled before the digest, leave it (missed
  // is better than twice).
  const first = new Map<number, number>();
  for (const { occurredAt, notifiedAt } of rows) {
    if (notifiedAt === null) continue;
    const at = occurredAt.getTime();
    first.set(at, Math.min(first.get(at) ?? Infinity, notifiedAt.getTime()));
  }
  return new Set([...first].filter(([, at]) => at > since.getTime()).map(([at]) => at));
}

/** The issues and projects behind `rows` that the user can see now. */
async function visibleSubjects(
  { tx }: HandlerContext,
  userId: string,
  rows: readonly Row[],
): Promise<Map<string, Subject>> {
  const teamIds = new Set(
    (
      await tx
        .select({ teamId: teamMemberships.teamId })
        .from(teamMemberships)
        .where(eq(teamMemberships.userId, userId))
    ).map((row) => row.teamId),
  );
  const subjects = new Map<string, Subject>();
  const issueIds = rows.flatMap((row) => (row.issueId === null ? [] : [row.issueId]));
  if (issueIds.length > 0) {
    const found = await tx
      .select({
        id: issues.id,
        teamId: issues.teamId,
        number: issues.number,
        title: issues.title,
        priority: issues.priority,
      })
      .from(issues)
      .where(and(inArray(issues.id, issueIds), isNull(issues.deletedAt)));
    const keys = new Map(
      (
        await tx
          .select({ id: teams.id, key: teams.key, private: teams.private })
          .from(teams)
          .where(
            inArray(
              teams.id,
              found.map((issue) => issue.teamId),
            ),
          )
      ).map((team) => [team.id, team]),
    );
    for (const issue of found) {
      const team = keys.get(issue.teamId);
      if (team === undefined || (team.private && !teamIds.has(team.id))) continue;
      const identifier = `${team.key}-${issue.number}`;
      subjects.set(issue.id, {
        identifier,
        teamKey: team.key,
        title: issue.title,
        path: `/issue/${identifier}`,
        urgent: issue.priority === URGENT,
      });
    }
  }
  const projectIds = rows.flatMap((row) => (row.projectId === null ? [] : [row.projectId]));
  if (projectIds.length > 0) {
    const found = await tx
      .select({ id: projects.id, name: projects.name, syncGroups: projects.syncGroups })
      .from(projects)
      .where(and(inArray(projects.id, projectIds), isNull(projects.deletedAt)));
    for (const project of found) {
      const visible =
        project.syncGroups.includes('workspace') ||
        project.syncGroups.some(
          (group) => group.startsWith('team:') && teamIds.has(group.slice('team:'.length)),
        );
      if (!visible) continue;
      subjects.set(project.id, {
        title: project.name,
        path: `/project/${project.id}`,
        urgent: false,
      });
    }
  }
  return subjects;
}

/** `effectiveAt` (§4.5): the end of a past snooze, else the last event. */
const effectiveAt = (row: Row, now: Date): number =>
  (row.snoozedUntil !== null && row.snoozedUntil <= now
    ? row.snoozedUntil
    : row.lastEventAt
  ).getTime();

export default handler(notificationSendDigest, async (ctx, input) => {
  const { tx } = ctx;
  const nothing = { notifications: 0 };
  const now = ctx.now();
  const [user] = await tx
    .select({ email: users.email, active: users.active })
    .from(users)
    .where(eq(users.id, input.user));
  if (user === undefined || !user.active) return nothing;
  const [preferences] = await tx
    .select({ values: userPreferences.values })
    .from(userPreferences)
    .where(eq(userPreferences.id, input.user));
  const settings = readNotificationSettings(preferences?.values).email;
  if (!settings.enabled) return nothing;

  // The first run only starts the clock: nothing already there is emailed (§6.1 step 1).
  const started = await tx
    .insert(notificationEmailState)
    .values({ userId: input.user, lastDigestAt: now })
    .onConflictDoNothing()
    .returning({ userId: notificationEmailState.userId });
  if (started.length > 0) return nothing;
  const [state] = await tx
    .select({ lastDigestAt: notificationEmailState.lastDigestAt })
    .from(notificationEmailState)
    .where(eq(notificationEmailState.userId, input.user))
    .for('update');
  if (state === undefined) return nothing;
  const since = state.lastDigestAt;

  // Unread and awake, with the newest entry's kind on for email.
  const unread = (
    await tx
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, input.user), isNull(notifications.readAt), awake(now)))
  ).flatMap((row) => {
    const newest = row.entries.at(-1);
    return newest !== undefined && settings[NOTIFICATION_CATEGORY[newest.type]]
      ? [{ row, newest, effective: effectiveAt(row, now) }]
      : [];
  });
  const late = await arrivedSince(
    ctx,
    unread.filter((one) => one.effective <= since.getTime()).map((one) => one.newest),
    since,
  );
  const fresh = unread.filter(
    (one) => one.effective > since.getTime() || late.has(Date.parse(one.newest.at)),
  );
  if (fresh.length === 0) return nothing;
  const subjects = await visibleSubjects(
    ctx,
    input.user,
    fresh.map((one) => one.row),
  );
  const eligible = fresh.flatMap((one) => {
    const subject = subjects.get(one.row.issueId ?? one.row.projectId ?? '');
    return subject === undefined ? [] : [{ ...one, subject }];
  });

  // A row's age counts from its first event no digest has seen, so one that keeps getting events
  // is not put off for ever.
  const age = ({ row, effective }: (typeof eligible)[number]): number => {
    const waiting = row.entries
      .map((entry) => Date.parse(entry.at))
      .filter((at) => at > since.getTime());
    return now.getTime() - Math.min(effective, ...waiting);
  };
  const due = eligible.some(
    (one) => age(one) >= DUE_AFTER || (one.subject.urgent && age(one) >= URGENT_DUE_AFTER),
  );
  if (!due) return nothing;

  if (ctx.publicUrl === undefined) throw new Error('notification.sendDigest needs SURFACE_URL');
  const link = (path: string) => new URL(path, ctx.publicUrl).toString();
  const listed = [...eligible]
    .sort((a, b) => b.effective - a.effective || (a.row.id < b.row.id ? -1 : 1))
    .slice(0, DIGEST_ITEM_LIMIT);
  const actorIds = listed.flatMap((one) =>
    one.newest.actorId === null ? [] : [one.newest.actorId],
  );
  const names = new Map(
    actorIds.length === 0
      ? []
      : (
          await tx
            .select({ id: users.id, displayName: users.displayName })
            .from(users)
            .where(inArray(users.id, actorIds))
        ).map((row) => [row.id, row.displayName]),
  );
  const statusIds = listed.flatMap((one) =>
    one.newest.statusId === null ? [] : [one.newest.statusId],
  );
  const statuses = new Map(
    statusIds.length === 0
      ? []
      : (
          await tx
            .select({ id: workflowStatuses.id, name: workflowStatuses.name })
            .from(workflowStatuses)
            .where(inArray(workflowStatuses.id, statusIds))
        ).map((row) => [row.id, row.name]),
  );
  const [home] = await tx.select({ name: workspace.name }).from(workspace);
  const queued = await ctx.enqueueEmail({
    template: 'digest',
    to: user.email,
    workspaceName: home?.name ?? 'Surface',
    link: link('/inbox'),
    settingsLink: link('/settings/account/notifications'),
    total: eligible.length,
    items: listed.map(({ row, newest, subject }) => {
      const said = notificationSentence(newest, names.get(newest.actorId ?? '') ?? 'Surface', {
        statusName: statuses.get(newest.statusId ?? ''),
        teamKey: subject.teamKey,
      });
      return {
        ...(subject.identifier === undefined ? {} : { identifier: subject.identifier }),
        title: subject.title,
        what: row.eventCount > 1 ? `${said} and ${row.eventCount - 1} more` : said,
        link: link(subject.path),
      };
    }),
  });
  // No SMTP: nothing was queued, so nothing is marked as sent.
  if (!queued) return nothing;
  // A server with a clock behind must not send these rows again.
  const covered = Math.max(now.getTime(), ...eligible.map((one) => one.effective));
  await tx
    .update(notificationEmailState)
    .set({ lastDigestAt: new Date(covered) })
    .where(eq(notificationEmailState.userId, input.user));
  return { notifications: eligible.length };
});
