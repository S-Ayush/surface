/**
 * The post-handler check of SPEC-040 §5.1 (executor step 10; PLAN-040 S2): from the operation's
 * events, subscribe the people they name (§4.2), then delete what someone can no longer see. All
 * of it through the repo, in the operation's transaction. Every issue whose subscriptions it
 * writes is locked by the handler already, or new in this transaction. Memberships are plain
 * reads: it takes no team lock, because it runs after the issue lock (SPEC-011 §4.8).
 *
 * §5.1's table lives here, so a new event that shrinks an audience is added in one place.
 */
import { mentionedIn, subscriptionId, type SubscriptionReason } from '@surface/domain';
import { and, eq, inArray, notInArray, or, type SQL } from 'drizzle-orm';
import {
  comments,
  documents,
  issues,
  notifications,
  projects,
  subscriptions,
  teamMemberships,
  teams,
  users,
} from '../db/schema/index.js';
import type { DomainEvent } from '../executor/context.js';
import type { PostHandlerCheck } from '../executor/execute.js';

type State = Parameters<PostHandlerCheck>[0];

interface Wanted {
  readonly issueId: string;
  readonly userId: string;
  readonly reason: SubscriptionReason;
}

const text = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

const changedTo = (event: DomainEvent, field: string): unknown => event.changes?.[field]?.to;

/** The new team's id of a `changes.team` move. */
function movedTo(event: DomainEvent): string | undefined {
  const to = changedTo(event, 'team');
  return typeof to === 'object' && to !== null && 'id' in to ? text(to.id) : undefined;
}

const issueOf = (event: DomainEvent): string | undefined =>
  event.subject.type === 'issue' ? event.subject.id : text(event.data?.['issueId']);

const unique = <T>(values: readonly (T | null | undefined)[]): T[] => [
  ...new Set(values.filter((value): value is T => value !== null && value !== undefined)),
];

/** §4.2: who the events subscribe, before visibility and existing rows are looked at. */
async function wantedBy({ tx, events }: State): Promise<Wanted[]> {
  const out: Wanted[] = [];
  const add = (issueId: string | undefined, userId: unknown, reason: SubscriptionReason) => {
    const id = text(userId);
    if (issueId !== undefined && id !== undefined) out.push({ issueId, userId: id, reason });
  };
  const created = unique(events.map((e) => (e.type === 'issue.created' ? e.subject.id : null)));
  const creators = new Map(
    created.length === 0
      ? []
      : (
          await tx
            .select({ id: issues.id, creatorId: issues.creatorId })
            .from(issues)
            .where(inArray(issues.id, created))
        ).map((row) => [row.id, row.creatorId]),
  );
  const commentIds = unique(
    events.map((e) => (e.type === 'comment.created' ? e.subject.id : null)),
  );
  const authors =
    commentIds.length === 0
      ? []
      : await tx
          .select({ issueId: comments.issueId, userId: comments.userId })
          .from(comments)
          .where(inArray(comments.id, commentIds));
  for (const event of events) {
    if (event.type === 'issue.created') {
      add(event.subject.id, creators.get(event.subject.id), 'creator');
      add(event.subject.id, event.data?.['assigneeId'], 'assignee');
    } else if (event.type === 'issue.updated') {
      add(event.subject.id, changedTo(event, 'assigneeId'), 'assignee');
    }
  }
  for (const author of authors) add(author.issueId, author.userId, 'commenter');
  for (const event of events) {
    for (const userId of mentionedIn(event)) add(issueOf(event), userId, 'mention');
  }
  return out;
}

/** Inserts a row for each wanted pair that has none: it never re-subscribes anyone. */
async function subscribe(state: State): Promise<void> {
  const wanted = await wantedBy(state);
  if (wanted.length === 0) return;
  const { tx, repo } = state;
  const issueIds = unique(wanted.map((w) => w.issueId));
  const userIds = unique(wanted.map((w) => w.userId));
  const issueRows = await tx
    .select({ id: issues.id, teamId: issues.teamId, private: teams.private })
    .from(issues)
    .innerJoin(teams, eq(teams.id, issues.teamId))
    .where(inArray(issues.id, issueIds));
  const active = new Set(
    (
      await tx
        .select({ id: users.id })
        .from(users)
        .where(and(inArray(users.id, userIds), eq(users.active, true)))
    ).map((row) => row.id),
  );
  const privateTeams = unique(issueRows.map((row) => (row.private ? row.teamId : null)));
  const members = new Set(
    privateTeams.length === 0
      ? []
      : (
          await tx
            .select({ teamId: teamMemberships.teamId, userId: teamMemberships.userId })
            .from(teamMemberships)
            .where(
              and(
                inArray(teamMemberships.teamId, privateTeams),
                inArray(teamMemberships.userId, userIds),
              ),
            )
        ).map((row) => `${row.teamId}:${row.userId}`),
  );
  const have = new Set(
    (
      await tx
        .select({ userId: subscriptions.userId, issueId: subscriptions.issueId })
        .from(subscriptions)
        .where(
          and(inArray(subscriptions.issueId, issueIds), inArray(subscriptions.userId, userIds)),
        )
    ).map((row) => `${row.issueId}:${row.userId}`),
  );
  const byIssue = new Map(issueRows.map((row) => [row.id, row]));
  for (const { issueId, userId, reason } of wanted) {
    const issue = byIssue.get(issueId);
    const key = `${issueId}:${userId}`;
    if (issue === undefined || !active.has(userId) || have.has(key)) continue;
    if (issue.private && !members.has(`${issue.teamId}:${userId}`)) continue;
    have.add(key);
    await repo.insert('Subscription', {
      id: subscriptionId(issueId, userId),
      userId,
      issueId,
      reason,
      active: true,
    });
  }
}

async function dropNotifications({ tx, repo }: State, where: SQL | undefined): Promise<void> {
  if (where === undefined) return;
  const rows = await tx.select({ id: notifications.id }).from(notifications).where(where);
  if (rows.length > 0) {
    await repo.deleteWhere(
      'Notification',
      'id',
      rows.map((row) => row.id),
    );
  }
}

async function dropSubscriptions({ tx, repo }: State, where: SQL | undefined): Promise<void> {
  if (where === undefined) return;
  const rows = await tx.select({ id: subscriptions.id }).from(subscriptions).where(where);
  if (rows.length > 0) {
    await repo.deleteWhere(
      'Subscription',
      'id',
      rows.map((row) => row.id),
    );
  }
}

async function privateTeam({ tx }: State, teamId: string): Promise<boolean> {
  const [team] = await tx
    .select({ private: teams.private })
    .from(teams)
    .where(eq(teams.id, teamId));
  return team?.private === true;
}

const membersOf = ({ tx }: State, teamId: string) =>
  tx
    .select({ userId: teamMemberships.userId })
    .from(teamMemberships)
    .where(eq(teamMemberships.teamId, teamId));

/** §5.1's table: what each event takes away. */
async function removeLost(state: State): Promise<void> {
  const { tx, events } = state;
  const deletedIssues: string[] = [];
  const deletedProjects: string[] = [];
  const deletedDocuments: string[] = [];
  for (const event of events) {
    const id = event.subject.id;
    if (event.type === 'issue.deleted') deletedIssues.push(id);
    else if (event.type === 'project.deleted') deletedProjects.push(id);
    else if (event.type === 'document.deleted') deletedDocuments.push(id);
    else if (event.type === 'team.member_removed') {
      const userId = text(event.data?.['userId']);
      if (userId === undefined || !(await privateTeam(state, id))) continue;
      const theirIssues = tx.select({ id: issues.id }).from(issues).where(eq(issues.teamId, id));
      const theirProjects = tx
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.leadTeamId, id));
      // SPEC-043 §5.1: the team's documents and those of the projects it leads go with it.
      const theirDocuments = tx
        .select({ id: documents.id })
        .from(documents)
        .where(or(eq(documents.teamId, id), inArray(documents.projectId, theirProjects)));
      await dropNotifications(
        state,
        and(
          eq(notifications.userId, userId),
          or(
            inArray(notifications.issueId, theirIssues),
            inArray(notifications.projectId, theirProjects),
            inArray(notifications.documentId, theirDocuments),
          ),
        ),
      );
      await dropSubscriptions(
        state,
        and(eq(subscriptions.userId, userId), inArray(subscriptions.issueId, theirIssues)),
      );
    } else if (event.type === 'issue.updated') {
      const teamId = movedTo(event);
      if (teamId === undefined || !(await privateTeam(state, teamId))) continue;
      await dropNotifications(
        state,
        and(
          eq(notifications.issueId, id),
          notInArray(notifications.userId, membersOf(state, teamId)),
        ),
      );
      await dropSubscriptions(
        state,
        and(
          eq(subscriptions.issueId, id),
          notInArray(subscriptions.userId, membersOf(state, teamId)),
        ),
      );
    } else if (event.type === 'project.updated') {
      // A project whose lead team is now private leaves everyone else's sight.
      const [project] = await tx
        .select({ teamId: projects.leadTeamId, private: teams.private })
        .from(projects)
        .innerJoin(teams, eq(teams.id, projects.leadTeamId))
        .where(eq(projects.id, id));
      if (project === undefined || !project.private) continue;
      await dropNotifications(
        state,
        and(
          or(
            eq(notifications.projectId, id),
            inArray(
              notifications.documentId,
              tx.select({ id: documents.id }).from(documents).where(eq(documents.projectId, id)),
            ),
          ),
          notInArray(notifications.userId, membersOf(state, project.teamId)),
        ),
      );
    }
  }
  const gone = [
    // SPEC-040 §5.1: a deleted project hides its documents with it.
    deletedProjects.length > 0
      ? inArray(
          notifications.documentId,
          tx
            .select({ id: documents.id })
            .from(documents)
            .where(inArray(documents.projectId, deletedProjects)),
        )
      : undefined,
    deletedIssues.length > 0 ? inArray(notifications.issueId, deletedIssues) : undefined,
    deletedProjects.length > 0 ? inArray(notifications.projectId, deletedProjects) : undefined,
    deletedDocuments.length > 0 ? inArray(notifications.documentId, deletedDocuments) : undefined,
  ].filter((where) => where !== undefined);
  if (gone.length > 0) await dropNotifications(state, or(...gone));
}

export const notificationsAfterOperation: PostHandlerCheck = async (state) => {
  // Queries emit nothing; most mutations have nothing for this check either.
  if (state.events.length === 0) return;
  await subscribe(state);
  await removeLost(state);
};
