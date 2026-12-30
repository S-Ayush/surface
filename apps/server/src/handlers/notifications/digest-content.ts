/**
 * What a digest may hold and say (SPEC-040 §6.1), read twice: by `notification.sendDigest` to
 * decide what is due, and by the email worker right before SMTP, so that what the person may no
 * longer see is never sent.
 */
import {
  emailOnSince,
  NOTIFICATION_CATEGORY,
  notificationSentence,
  readNotificationSettings,
  type NotificationEntry,
} from '@surface/domain';
import { and, between, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool } from '../../db/pool.js';
import {
  eventOutbox,
  issues,
  notifications,
  projects,
  teamMemberships,
  teams,
  userPreferences,
  users,
  workflowStatuses,
  workspace,
} from '../../db/schema/index.js';
import type { DigestJob } from '../../mail/job.js';
import type { DigestEmail } from '../../mail/templates.js';
import { awake } from './shared.js';

/** The rows one digest lists; it counts the rest. */
export const DIGEST_ITEM_LIMIT = 20;
/** An event this much older than now is not looked for in the outbox. */
const LATE_HORIZON = 7 * 24 * 60 * 60_000;
/** An event's id is made within this long of its `occurred_at`. */
const ID_WINDOW = 5 * 60_000;
const URGENT = 1;

type Db = Pick<NodePgDatabase, 'select'>;
type Row = typeof notifications.$inferSelect;

/** What a digest says about a row's record. */
export interface Subject {
  readonly identifier?: string;
  readonly teamId?: string;
  readonly teamKey?: string;
  readonly title: string;
  readonly path: string;
  readonly urgent: boolean;
}

/** A row with the entry the digest is about. */
export interface Candidate {
  readonly row: Row;
  readonly entry: NotificationEntry;
  readonly effective: number;
}

/** The recipient as of now: `undefined` if deactivated or with email off. */
export async function digestRecipient(db: Db, userId: string) {
  const [user] = await db
    .select({ email: users.email, active: users.active })
    .from(users)
    .where(eq(users.id, userId));
  if (user === undefined || !user.active) return undefined;
  const [preferences] = await db
    .select({ values: userPreferences.values })
    .from(userPreferences)
    .where(eq(userPreferences.id, userId));
  const settings = readNotificationSettings(preferences?.values).email;
  if (!settings.enabled) return undefined;
  return {
    email: user.email,
    /** Whether an entry may be emailed: its kind is on, and it is from after that was turned on. */
    wants(entry: NotificationEntry): boolean {
      const category = NOTIFICATION_CATEGORY[entry.type];
      return (
        settings[category] && Date.parse(entry.at) > emailOnSince(preferences?.values, category)
      );
    },
    onSince: (entry: NotificationEntry) =>
      emailOnSince(preferences?.values, NOTIFICATION_CATEGORY[entry.type]),
  };
}

/** `effectiveAt` (§4.5): the end of a past snooze, else the last event. */
export const effectiveAt = (row: Row, now: Date): number =>
  (row.snoozedUntil !== null && row.snoozedUntil <= now
    ? row.snoozedUntil
    : row.lastEventAt
  ).getTime();

/** The smallest or largest UUIDv7 a millisecond can hold, to search event ids by time. */
function idAt(ms: number, fill: '0' | 'f'): string {
  const time = Math.max(0, ms).toString(16).padStart(12, '0');
  const tail = fill.repeat(3);
  return `${time.slice(0, 8)}-${time.slice(8)}-7${tail}-${fill === '0' ? '8' : 'b'}${tail}-${fill.repeat(12)}`;
}

/**
 * The rows whose entry fan-out wrote after `since`: an event that reached the Inbox after a digest
 * covering its time, so no digest has seen it. Its row may keep an older `effectiveAt` (§4.4), and
 * after a read it holds that event alone. Events are found by id range (their ids are UUIDv7 of
 * the same moment, so the primary key serves) and by what they are about.
 */
export async function arrivedSince(
  db: Db,
  candidates: readonly Candidate[],
  since: Date,
  now: Date,
): Promise<Set<string>> {
  const looked = candidates.filter(
    ({ entry }) => now.getTime() - Date.parse(entry.at) < LATE_HORIZON,
  );
  if (looked.length === 0) return new Set();
  const about = ({ row, entry }: Candidate) =>
    [row.issueId, row.projectId, entry.commentId].filter((id): id is string => id !== null);
  const rows = await db
    .select({
      occurredAt: eventOutbox.occurredAt,
      notifiedAt: eventOutbox.notifiedAt,
      subject: eventOutbox.subject,
    })
    .from(eventOutbox)
    .where(
      or(
        ...looked.map((one) => {
          const at = Date.parse(one.entry.at);
          return and(
            between(eventOutbox.id, idAt(at - 1, '0'), idAt(at + ID_WINDOW, 'f')),
            eq(eventOutbox.occurredAt, new Date(at)),
            inArray(sql`${eventOutbox.subject}->>'id'`, about(one)),
          );
        }),
      ),
    );
  // Events of one operation share a time: if any was handled before the digest, leave it (missed
  // is better than twice).
  const first = new Map<string, number>();
  for (const { occurredAt, notifiedAt, subject } of rows) {
    if (notifiedAt === null) continue;
    const id = (subject as { id?: unknown } | null)?.id;
    const key = `${String(id)} ${occurredAt.getTime()}`;
    first.set(key, Math.min(first.get(key) ?? Infinity, notifiedAt.getTime()));
  }
  return new Set(
    looked
      .filter((one) => {
        const handled = about(one).flatMap(
          (id) => first.get(`${id} ${Date.parse(one.entry.at)}`) ?? [],
        );
        return handled.length > 0 && Math.min(...handled) > since.getTime();
      })
      .map((one) => one.row.id),
  );
}

/** The issues and projects behind `rows` that the user can see now. */
export async function visibleSubjects(
  db: Db,
  userId: string,
  rows: readonly Row[],
): Promise<Map<string, Subject>> {
  const teamIds = new Set(
    (
      await db
        .select({ teamId: teamMemberships.teamId })
        .from(teamMemberships)
        .where(eq(teamMemberships.userId, userId))
    ).map((row) => row.teamId),
  );
  const subjects = new Map<string, Subject>();
  const issueIds = rows.flatMap((row) => (row.issueId === null ? [] : [row.issueId]));
  if (issueIds.length > 0) {
    const found = await db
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
        await db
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
        teamId: team.id,
        teamKey: team.key,
        title: issue.title,
        path: `/issue/${identifier}`,
        urgent: issue.priority === URGENT,
      });
    }
  }
  const projectIds = rows.flatMap((row) => (row.projectId === null ? [] : [row.projectId]));
  if (projectIds.length > 0) {
    const found = await db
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

/**
 * The digest `job` asks for, as the person may see it at `now`: rows since read, snoozed, deleted,
 * out of sight or of a kind turned off are dropped, and `undefined` means nothing is left to send.
 */
export async function composeDigest(
  db: Db,
  job: DigestJob,
  now: Date,
): Promise<{ to: string; email: DigestEmail } | undefined> {
  const recipient = await digestRecipient(db, job.userId);
  if (recipient === undefined) return undefined;
  const at = new Map(job.rows.map((row) => [row.id, row.at]));
  const found = await db
    .select()
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, job.userId),
        inArray(notifications.id, [...at.keys()]),
        isNull(notifications.readAt),
        awake(now),
      ),
    );
  const unread = found.flatMap((row) => {
    const entry = row.entries.findLast((one) => one.at === at.get(row.id));
    return entry !== undefined && recipient.wants(entry)
      ? [{ row, entry, effective: effectiveAt(row, now) }]
      : [];
  });
  if (unread.length === 0) return undefined;
  const subjects = await visibleSubjects(
    db,
    job.userId,
    unread.map((one) => one.row),
  );
  const visible = unread.flatMap((one) => {
    const subject = subjects.get(one.row.issueId ?? one.row.projectId ?? '');
    return subject === undefined ? [] : [{ ...one, subject }];
  });
  if (visible.length === 0) return undefined;
  const listed = [...visible]
    .sort((a, b) => b.effective - a.effective || (a.row.id < b.row.id ? -1 : 1))
    .slice(0, DIGEST_ITEM_LIMIT);
  const actorIds = listed.flatMap((one) => (one.entry.actorId === null ? [] : [one.entry.actorId]));
  const names = new Map(
    actorIds.length === 0
      ? []
      : (
          await db
            .select({ id: users.id, displayName: users.displayName })
            .from(users)
            .where(inArray(users.id, actorIds))
        ).map((row) => [row.id, row.displayName]),
  );
  const statusIds = listed.flatMap((one) =>
    one.entry.statusId === null ? [] : [one.entry.statusId],
  );
  const statuses = new Map(
    statusIds.length === 0
      ? []
      : (
          await db
            .select({
              id: workflowStatuses.id,
              name: workflowStatuses.name,
              teamId: workflowStatuses.teamId,
            })
            .from(workflowStatuses)
            .where(inArray(workflowStatuses.id, statusIds))
        ).map((row) => [row.id, row]),
  );
  const [home] = await db.select({ name: workspace.name }).from(workspace);
  return {
    to: recipient.email,
    email: {
      template: 'digest',
      workspaceName: home?.name ?? 'Surface',
      link: job.link,
      settingsLink: job.settingsLink,
      total: visible.length,
      items: listed.map(({ row, entry, subject }) => {
        // A status is named only by the team the issue is in now: an issue can have left a team
        // the person was never in.
        const status = statuses.get(entry.statusId ?? '');
        const said = notificationSentence(entry, names.get(entry.actorId ?? '') ?? 'Surface', {
          statusName: status?.teamId === subject.teamId ? status?.name : undefined,
          teamKey: subject.teamKey,
        });
        return {
          ...(subject.identifier === undefined ? {} : { identifier: subject.identifier }),
          title: subject.title,
          what: row.eventCount > 1 ? `${said} and ${row.eventCount - 1} more` : said,
          link: new URL(subject.path, job.link).toString(),
        };
      }),
    },
  };
}

/** `composeDigest` for the email worker: one snapshot of the database. */
export function digestComposer(pool: Pool, clock: () => Date) {
  const db = drizzle({ client: pool, casing: 'snake_case' });
  return (job: DigestJob) =>
    db.transaction((tx) => composeDigest(tx, job, clock()), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
}
