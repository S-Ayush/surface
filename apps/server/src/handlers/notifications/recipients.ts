/**
 * Who one event notifies (SPEC-040 §4.3, §5.2): the facts §4.3 needs, then the visibility and
 * settings rules. Plain reads: the caller already holds the record's team and row locks, which
 * `team.removeMember` and `issue.moveTeam` take in a conflicting mode.
 */
import {
  isSubscribed,
  NOTIFICATION_CATEGORY,
  readNotificationSettings,
  recipientsOf,
  type NotifiableEvent,
  type NotificationType,
} from '@surface/domain';
import { and, eq, inArray } from 'drizzle-orm';
import {
  subscriptions,
  teamMemberships,
  userPreferences,
  users,
  workflowStatuses,
} from '../../db/schema/index.js';
import type { HandlerContext } from '../../executor/context.js';

/** The locked record the event is about. */
export type NotifiedRecord =
  | {
      readonly kind: 'issue';
      readonly id: string;
      readonly teamId: string;
      readonly privateTeam: boolean;
      readonly creatorId: string;
      readonly assigneeId: string | null;
    }
  | { readonly kind: 'project'; readonly id: string; readonly syncGroups: readonly string[] };

const statusIdsOf = (event: NotifiableEvent): string[] => {
  const changes = event.changes as { statusId?: { from?: unknown; to?: unknown } } | null;
  return [changes?.statusId?.from, changes?.statusId?.to].filter(
    (id): id is string => typeof id === 'string',
  );
};

/** The users among `candidates` who can see the record now. */
async function whoCanSee(
  { tx }: HandlerContext,
  record: NotifiedRecord,
  candidates: readonly string[],
): Promise<Set<string>> {
  const active = (
    await tx
      .select({ id: users.id })
      .from(users)
      .where(and(inArray(users.id, [...candidates]), eq(users.active, true)))
  ).map((row) => row.id);
  let teamIds: string[];
  if (record.kind === 'issue') {
    if (!record.privateTeam) return new Set(active);
    teamIds = [record.teamId];
  } else {
    if (record.syncGroups.includes('workspace')) return new Set(active);
    teamIds = record.syncGroups
      .filter((group) => group.startsWith('team:'))
      .map((group) => group.slice('team:'.length));
  }
  if (teamIds.length === 0 || active.length === 0) return new Set();
  const members = await tx
    .select({ userId: teamMemberships.userId })
    .from(teamMemberships)
    .where(and(inArray(teamMemberships.teamId, teamIds), inArray(teamMemberships.userId, active)));
  const stillActive = new Set(active);
  return new Set(members.map((row) => row.userId).filter((id) => stillActive.has(id)));
}

async function subscribersOf(
  { tx }: HandlerContext,
  issue: Extract<NotifiedRecord, { kind: 'issue' }>,
): Promise<string[]> {
  const rows = await tx
    .select({ userId: subscriptions.userId, active: subscriptions.active })
    .from(subscriptions)
    .where(eq(subscriptions.issueId, issue.id));
  const byUser = new Map(rows.map((row) => [row.userId, row]));
  const candidates = new Set([...byUser.keys(), issue.creatorId]);
  if (issue.assigneeId !== null) candidates.add(issue.assigneeId);
  return [...candidates].filter((userId) => isSubscribed(byUser.get(userId), issue, userId));
}

/** Each user to notify and their type, ascending by user id (the order the rows are written in). */
export async function recipients(
  ctx: HandlerContext,
  event: NotifiableEvent,
  record: NotifiedRecord,
  actorId: string | null,
): Promise<[string, NotificationType][]> {
  const { tx } = ctx;
  const statusIds = statusIdsOf(event);
  const categories = new Map(
    statusIds.length === 0
      ? []
      : (
          await tx
            .select({ id: workflowStatuses.id, category: workflowStatuses.category })
            .from(workflowStatuses)
            .where(inArray(workflowStatuses.id, statusIds))
        ).map((row) => [row.id, row.category]),
  );
  const issue = record.kind === 'issue' ? record : undefined;
  const triageMembers =
    issue === undefined
      ? []
      : (
          await tx
            .select({ userId: teamMemberships.userId })
            .from(teamMemberships)
            .where(
              and(
                eq(teamMemberships.teamId, issue.teamId),
                eq(teamMemberships.triageResponsible, true),
              ),
            )
        ).map((row) => row.userId);
  const matched = recipientsOf(event, {
    actorId,
    creatorId: issue?.creatorId,
    assigneeId: issue?.assigneeId,
    subscribers: issue === undefined ? [] : await subscribersOf(ctx, issue),
    triageMembers,
    categoryOfStatus: (id) => categories.get(id),
  });
  if (matched.size === 0) return [];

  const candidates = [...matched.keys()];
  const visible = await whoCanSee(ctx, record, candidates);
  const preferences = new Map(
    (
      await tx
        .select({ id: userPreferences.id, values: userPreferences.values })
        .from(userPreferences)
        .where(inArray(userPreferences.id, candidates))
    ).map((row) => [row.id, row.values]),
  );
  return [...matched]
    .flatMap(([userId, types]): [string, NotificationType][] => {
      if (!visible.has(userId)) return [];
      const { inbox } = readNotificationSettings(preferences.get(userId) ?? {});
      const type = types.find((candidate) => inbox[NOTIFICATION_CATEGORY[candidate]]);
      return type === undefined ? [] : [[userId, type]];
    })
    .sort(([a], [b]) => (a < b ? -1 : 1));
}
