/**
 * Inbox rules (SPEC-040 §4.3, §4.4, §5.2; PLAN-040 S1): who a domain event notifies, how it lands
 * in a user's row, and which rows pruning removes. Pure: visibility is the server's to check.
 */
import type { NotificationCategory } from './notification-settings.js';

/** In the order of §4.3's table: of those that match a user, the first that is on wins. */
export const NOTIFICATION_TYPES = [
  'mentioned',
  'assigned',
  'triage_new',
  'triage_outcome',
  'status_changed',
  'made_urgent',
  'commented',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export const TRIAGE_OUTCOMES = ['accepted', 'declined', 'duplicate'] as const;
export type TriageOutcome = (typeof TRIAGE_OUTCOMES)[number];

export const NOTIFICATION_CATEGORY: Readonly<Record<NotificationType, NotificationCategory>> = {
  mentioned: 'mentions',
  assigned: 'assignments',
  triage_new: 'triage',
  triage_outcome: 'triage',
  status_changed: 'statusChanges',
  made_urgent: 'statusChanges',
  commented: 'comments',
};

/** A status of these categories is final: moving into one from another category notifies. */
const CLOSED_CATEGORIES: readonly string[] = ['completed', 'canceled', 'duplicate'];

/** A domain event as the outbox holds it, its json not yet trusted. */
export interface NotifiableEvent {
  readonly type: string;
  readonly changes?: unknown;
  readonly data?: unknown;
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const text = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

const change = (event: NotifiableEvent, field: string) => record(record(event.changes)[field]);

/** The users `data.mentioned` names (SPEC-041). */
export function mentionedIn(event: NotifiableEvent): string[] {
  const mentioned = record(event.data)['mentioned'];
  return Array.isArray(mentioned)
    ? [...new Set(mentioned.filter((id): id is string => typeof id === 'string'))]
    : [];
}

/** The user an event assigns the issue to: `issue.created`'s assignee, or a new one. */
export function newAssigneeOf(event: NotifiableEvent): string | undefined {
  if (event.type === 'issue.created') return text(record(event.data)['assigneeId']);
  return event.type === 'issue.updated' ? text(change(event, 'assigneeId')['to']) : undefined;
}

/** Whether §4.3 can match the event at all: what the producer queues. */
export function canNotify(event: NotifiableEvent): boolean {
  if (mentionedIn(event).length > 0 || newAssigneeOf(event) !== undefined) return true;
  if (event.type === 'comment.created' || event.type === 'issue.triaged') return true;
  if (record(event.data)['triage'] === true) {
    return event.type === 'issue.created' || event.type === 'issue.updated';
  }
  return (
    event.type === 'issue.updated' &&
    (text(change(event, 'statusId')['to']) !== undefined || change(event, 'priority')['to'] === 1)
  );
}

/** What a recipient computation needs to know besides the event. */
export interface RecipientFacts {
  readonly actorId: string | null;
  readonly creatorId?: string | undefined;
  /** The issue's assignee now. */
  readonly assigneeId?: string | null | undefined;
  readonly subscribers: readonly string[];
  /** The team's triage-responsible members (SPEC-042). */
  readonly triageMembers: readonly string[];
  categoryOfStatus(statusId: string): string | undefined;
}

/** The outcome `issue.triaged` carries in `data.outcome` (SPEC-042). */
export function triageOutcomeOf(event: NotifiableEvent): TriageOutcome | null {
  const outcome = record(event.data)['outcome'];
  return TRIAGE_OUTCOMES.find((value) => value === outcome) ?? null;
}

/** The status a change moves into, when it closes the issue (§4.3 `status_changed`). */
export function closingStatusOf(
  event: NotifiableEvent,
  categoryOfStatus: RecipientFacts['categoryOfStatus'],
): string | undefined {
  if (event.type !== 'issue.updated') return undefined;
  const status = change(event, 'statusId');
  const to = text(status['to']);
  const from = text(status['from']);
  if (to === undefined) return undefined;
  const after = categoryOfStatus(to);
  if (after === undefined || !CLOSED_CATEGORIES.includes(after)) return undefined;
  return from !== undefined && categoryOfStatus(from) === after ? undefined : to;
}

/**
 * Each user the event matches, with every type that matches in the table's order (§4.3 rule 1).
 * The caller applies visibility and settings (rules 2 and 3), then takes the first type left
 * (rule 4): one switched off must not silence the next.
 */
export function recipientsOf(
  event: NotifiableEvent,
  facts: RecipientFacts,
): Map<string, NotificationType[]> {
  const out = new Map<string, NotificationType[]>();
  const add = (userId: string | null | undefined, type: NotificationType) => {
    if (userId === null || userId === undefined || userId === facts.actorId) return;
    const types = out.get(userId);
    if (types === undefined) out.set(userId, [type]);
    else if (!types.includes(type)) types.push(type);
  };
  const data = record(event.data);
  const isIssue = event.type === 'issue.created' || event.type === 'issue.updated';

  for (const userId of mentionedIn(event)) add(userId, 'mentioned');
  add(newAssigneeOf(event), 'assigned');
  // `returned`: back in Triage straight after leaving it, which its members already know.
  if (isIssue && data['triage'] === true && data['returned'] !== true) {
    for (const userId of facts.triageMembers) add(userId, 'triage_new');
  }
  if (event.type === 'issue.triaged') add(facts.creatorId, 'triage_outcome');
  if (closingStatusOf(event, (id) => facts.categoryOfStatus(id)) !== undefined) {
    for (const userId of facts.subscribers) {
      // The creator of a triaged issue hears it as the triage outcome instead.
      if (data['triaged'] === true && userId === facts.creatorId) continue;
      add(userId, 'status_changed');
    }
  }
  if (event.type === 'issue.updated' && change(event, 'priority')['to'] === 1) {
    add(facts.assigneeId, 'made_urgent');
  }
  if (event.type === 'comment.created') {
    for (const userId of facts.subscribers) add(userId, 'commented');
  }
  return out;
}

export interface NotificationEntry {
  readonly type: NotificationType;
  readonly actorId: string | null;
  readonly commentId: string | null;
  readonly statusId: string | null;
  readonly outcome: TriageOutcome | null;
  /** ISO 8601. */
  readonly at: string;
}

export const NOTIFICATION_ENTRY_LIMIT = 10;

/** The fields of a row that an event changes. */
export interface NotificationContent {
  readonly type: NotificationType;
  readonly actorId: string | null;
  readonly commentId: string | null;
  readonly entries: readonly NotificationEntry[];
  readonly eventCount: number;
  readonly lastEventAt: string;
  readonly readAt: string | null;
  readonly snoozedUntil: string | null;
}

/**
 * How long an action can be undone and done again, or an issue can be out of Triage and back,
 * before it counts as news (SPEC-040 §4.3).
 */
export const TRIAGE_REPEAT_WINDOW_MS = 10 * 60_000;

/**
 * Whether a triage entry only says again what the row just said (SPEC-042 §6): the same stay, or
 * an action undone and done again, read or not. A different outcome is news.
 */
function repeatsTriage(row: NotificationContent, entry: NotificationEntry): boolean {
  if (entry.type !== 'triage_new' && entry.type !== 'triage_outcome') return false;
  const last = row.entries.findLast((old) => old.type === entry.type);
  return (
    last !== undefined &&
    last.outcome === entry.outcome &&
    Math.abs(Date.parse(entry.at) - Date.parse(last.at)) < TRIAGE_REPEAT_WINDOW_MS
  );
}

/**
 * The row after `entry` (§4.4), or undefined when it changes nothing: a repeated mention. `row` is
 * the user's row for the record, or undefined for the first event.
 */
export function addEntry(
  row: NotificationContent | undefined,
  entry: NotificationEntry,
): NotificationContent | undefined {
  const unread = row !== undefined && row.readAt === null;
  if (
    unread &&
    entry.type === 'mentioned' &&
    row.entries.some(
      (old) =>
        old.type === 'mentioned' &&
        old.commentId === entry.commentId &&
        old.actorId === entry.actorId,
    )
  ) {
    return undefined;
  }
  if (row !== undefined && repeatsTriage(row, entry)) return undefined;
  const until = row?.snoozedUntil ?? null;
  // Events can arrive out of order (a retry): an older one joins the entries, but the row's
  // headline and time never move back.
  const late = row !== undefined && Date.parse(entry.at) < Date.parse(row.lastEventAt);
  const head = late ? row : entry;
  const lastEventAt = late ? row.lastEventAt : entry.at;
  return {
    type: head.type,
    actorId: head.actorId,
    commentId: head.commentId,
    entries: unread
      ? [...row.entries, entry]
          .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
          .slice(-NOTIFICATION_ENTRY_LIMIT)
      : [entry],
    eventCount: unread ? row.eventCount + 1 : 1,
    lastEventAt,
    readAt: null,
    // A running snooze hides the row until its time; one that has ended is over (§4.5).
    snoozedUntil: until !== null && Date.parse(until) > Date.parse(lastEventAt) ? until : null,
  };
}

export const NOTIFICATION_RETENTION_DAYS = 90;
export const NOTIFICATION_ROW_LIMIT = 2000;

/**
 * The ids pruning deletes from one user's rows (§5.2): rows read more than 90 days ago, then,
 * above 2,000 rows, the oldest read ones first and the oldest unread ones next.
 */
export function notificationsToPrune(
  rows: readonly {
    readonly id: string;
    readonly readAt: string | null;
    readonly lastEventAt: string;
  }[],
  now: Date,
): string[] {
  const horizon = now.getTime() - NOTIFICATION_RETENTION_DAYS * 86_400_000;
  const old = rows.filter((row) => row.readAt !== null && Date.parse(row.readAt) < horizon);
  const gone = new Set(old.map((row) => row.id));
  const kept = rows.filter((row) => !gone.has(row.id));
  const excess = kept.length - NOTIFICATION_ROW_LIMIT;
  if (excess > 0) {
    const oldestFirst = [...kept].sort(
      (a, b) =>
        Number(a.readAt === null) - Number(b.readAt === null) ||
        Date.parse(a.lastEventAt) - Date.parse(b.lastEventAt) ||
        (a.id < b.id ? -1 : 1),
    );
    for (const row of oldestFirst.slice(0, excess)) gone.add(row.id);
  }
  return [...gone];
}

/**
 * What happened, in words (§7): "Leo commented". The Inbox row and the digest say the same.
 * `actor` is the person's name, or "Surface" for the system.
 */
export function notificationSentence(
  what: Pick<NotificationEntry, 'type'> & Partial<Pick<NotificationEntry, 'outcome'>>,
  actor: string,
  { statusName, teamKey }: { statusName?: string | undefined; teamKey?: string | undefined } = {},
): string {
  switch (what.type) {
    case 'mentioned':
      return `${actor} mentioned you`;
    case 'assigned':
      return `${actor} assigned the issue to you`;
    case 'commented':
      return `${actor} commented`;
    case 'status_changed':
      return statusName === undefined
        ? `${actor} closed it`
        : `${actor} marked it as ${statusName}`;
    case 'made_urgent':
      return `${actor} made it urgent`;
    case 'triage_new':
      return teamKey === undefined
        ? `New issue in triage from ${actor}`
        : `New issue in ${teamKey} triage from ${actor}`;
    case 'triage_outcome':
      if (what.outcome === 'declined') return `${actor} declined your issue`;
      if (what.outcome === 'duplicate') return `${actor} marked your issue as a duplicate`;
      return `${actor} accepted your issue`;
  }
}
