// The Inbox's rules on the client (SPEC-040 §4.5, §7; PLAN-040 S6), pure so the page, the sidebar
// count and their tests share them: which rows show, in what order, and what a row says.
import {
  compareNotifications,
  notificationState,
  type NotificationEntry,
  type NotificationState,
  type NotificationType,
  type SnoozeTimes,
  type StatusCategory,
} from '@surface/domain';
import type { LabelHue } from '@surface/ui';

export interface InboxRow extends SnoozeTimes {
  readonly id: string;
  readonly issueId: string | null;
  readonly projectId: string | null;
  readonly documentId: string | null;
  readonly type: NotificationType;
  readonly actorId: string | null;
  readonly commentId: string | null;
  readonly entries: readonly NotificationEntry[];
  readonly eventCount: number;
}

/** What a row is about, from the replica or the server. */
export type InboxRecord =
  | {
      readonly kind: 'issue';
      readonly identifier: string;
      readonly teamKey: string;
      readonly title: string;
      readonly status: {
        readonly name: string;
        readonly category: StatusCategory;
        readonly color?: LabelHue;
      };
      /** False: the server's answer, held in memory only. */
      readonly local: boolean;
    }
  | { readonly kind: 'project'; readonly name: string; readonly local: boolean }
  | { readonly kind: 'document'; readonly title: string; readonly local: boolean }
  /** Not on the device: asked for, not answered yet. */
  | { readonly kind: 'loading' }
  | { readonly kind: 'offline' }
  /** The person can't see it: the row is not shown and not counted. */
  | { readonly kind: 'hidden' };

export interface Recorded {
  readonly row: InboxRow;
  readonly record: InboxRecord;
}

export interface InboxEntry extends Recorded {
  readonly state: NotificationState;
}

export interface InboxDisplay {
  readonly showRead: boolean;
  readonly showSnoozed: boolean;
  readonly unreadFirst: boolean;
}

export const DEFAULT_DISPLAY: InboxDisplay = {
  showRead: true,
  showSnoozed: false,
  unreadFirst: false,
};

/**
 * The row that is open, as it was when it opened: showing it marks it read, which must neither
 * filter it out nor move it (`unreadFirst`) while it is open.
 */
export interface Pinned {
  readonly id: string;
  readonly unread: boolean;
}

export function inboxEntries(
  rows: readonly Recorded[],
  display: InboxDisplay,
  now: Date,
  pinned?: Pinned,
): InboxEntry[] {
  const unread = (entry: InboxEntry) =>
    entry.row.id === pinned?.id ? pinned.unread : entry.state === 'unread';
  return rows
    .map((entry) => ({ ...entry, state: notificationState(entry.row, now) }))
    .filter(
      (entry) =>
        entry.record.kind !== 'hidden' &&
        (display.showSnoozed || entry.state !== 'snoozed') &&
        (display.showRead || entry.state !== 'read' || entry.row.id === pinned?.id),
    )
    .sort(
      (a, b) =>
        (display.unreadFirst ? Number(unread(b)) - Number(unread(a)) : 0) ||
        compareNotifications(a.row, b.row, now),
    );
}

/** The sidebar's number: unread, not snoozed, and about something the person can see. */
export function unreadCount(rows: readonly Recorded[], now: Date): number {
  return rows.filter(
    ({ row, record }) => record.kind !== 'hidden' && notificationState(row, now) === 'unread',
  ).length;
}

/** The row to select once `id` leaves the list: the next one, else the previous one. */
export function neighbourOf(ids: readonly string[], id: string): string | undefined {
  const at = ids.indexOf(id);
  return at === -1 ? undefined : (ids[at + 1] ?? ids[at - 1]);
}

/** The next time a snoozed row wakes, or undefined. */
export function nextWake(rows: readonly Recorded[], now: Date): number | undefined {
  const times = rows
    .map(({ row }) => (row.snoozedUntil === null ? NaN : Date.parse(row.snoozedUntil)))
    .filter((time) => time > now.getTime());
  return times.length === 0 ? undefined : Math.min(...times);
}

/** "Leo commented", "Leo marked it as Done" (§7). `actor` is null for the system. */
export function whatHappened(
  row: InboxRow,
  record: InboxRecord,
  actor: string,
  statusName: string | undefined,
): string {
  const last = row.entries.at(-1);
  const said = (() => {
    switch (row.type) {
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
        return record.kind === 'issue'
          ? `New issue in ${record.teamKey} triage from ${actor}`
          : `New issue in triage from ${actor}`;
      case 'triage_outcome':
        if (last?.outcome === 'declined') return `${actor} declined your issue`;
        if (last?.outcome === 'duplicate') return `${actor} marked your issue as a duplicate`;
        return `${actor} accepted your issue`;
    }
  })();
  return row.eventCount > 1 ? `${said} and ${row.eventCount - 1} more` : said;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A row's compact time: "now", "5m", "3h", "2d", "4w", "Mar 4". */
export function shortAgo(iso: string, now: Date): string {
  const at = new Date(iso);
  const ago = now.getTime() - at.getTime();
  if (Number.isNaN(ago)) return '';
  if (ago < MINUTE) return 'now';
  if (ago < HOUR) return `${Math.floor(ago / MINUTE)}m`;
  if (ago < DAY) return `${Math.floor(ago / HOUR)}h`;
  if (ago < 7 * DAY) return `${Math.floor(ago / DAY)}d`;
  if (ago < 60 * DAY) return `${Math.floor(ago / (7 * DAY))}w`;
  return at.toLocaleDateString('en', {
    month: 'short',
    day: 'numeric',
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}
