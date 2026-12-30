// The actor's notifications with what each is about, kept current (SPEC-040 §7): the page and the
// sidebar's count read the same rows.
import { issueIdentifier, type NotificationEntry } from '@surface/domain';
import { Issue, Notification, Project, Team, WorkflowStatus } from '@surface/domain/model';
import { computed, type IComputedValue } from 'mobx';
import { useCallback, useEffect, useState } from 'react';
import type { AppModel } from '../../app/AppModel.js';
import { useApp, useObserved } from '../../app/context.js';
import {
  nextWake,
  unreadCount,
  type InboxRecord,
  type InboxRow,
  type Recorded,
} from './inbox-model.js';
import { remoteRecordsFor, type RemoteRecords } from './remote-records.js';

type Store = NonNullable<AppModel['readyStore']>;

function recordOf(
  store: Store,
  row: InboxRow,
  remote: RemoteRecords,
  online: boolean,
): InboxRecord {
  const unanswered: InboxRecord = { kind: online ? 'loading' : 'offline' };
  if (row.issueId !== null) {
    const issue = store.pool.get(Issue, row.issueId);
    if (issue !== undefined) {
      if (issue.deletedAt !== null) return { kind: 'hidden' };
      const team = store.pool.get(Team, issue.teamId);
      const status = store.pool.get(WorkflowStatus, issue.statusId);
      if (team !== undefined && status !== undefined) {
        return {
          kind: 'issue',
          identifier:
            issue.number === null ? `${team.key}-…` : issueIdentifier(team.key, issue.number),
          teamKey: team.key,
          title: issue.title,
          status: { name: status.name, category: status.category, color: status.color },
          local: true,
        };
      }
    }
  } else if (row.projectId !== null) {
    const project = store.pool.get(Project, row.projectId);
    if (project !== undefined) {
      return project.deletedAt === null
        ? { kind: 'project', name: project.name, local: true }
        : { kind: 'hidden' };
    }
  }
  return remote.get(row.id) ?? unanswered;
}

/**
 * The person's rows with what each is about. One computation per store, shared by the sidebar's
 * count, the host and the page: it is mapped once per change, not once per reader.
 */
export function readInbox(app: AppModel): Recorded[] | null {
  const store = app.readyStore;
  const userId = app.session?.userId;
  if (store === null || userId === undefined) return null;
  let byUser = views.get(store);
  if (byUser === undefined) {
    byUser = new Map();
    views.set(store, byUser);
  }
  let view = byUser.get(userId);
  if (view === undefined) {
    view = computed(() => mapInbox(store, userId));
    byUser.set(userId, view);
  }
  return view.get();
}

const views = new WeakMap<Store, Map<string, IComputedValue<Recorded[]>>>();

function mapInbox(store: Store, userId: string): Recorded[] {
  const remote = remoteRecordsFor(store);
  const online = store.connection === 'online';
  return store.pool
    .all(Notification)
    .filter((row) => row.userId === userId)
    .map((row) => {
      const plain: InboxRow = {
        id: row.id,
        issueId: row.issueId,
        projectId: row.projectId,
        documentId: row.documentId,
        type: row.type,
        actorId: row.actorId,
        commentId: row.commentId,
        entries: row.entries as unknown as readonly NotificationEntry[],
        eventCount: row.eventCount,
        lastEventAt: row.lastEventAt,
        readAt: row.readAt,
        snoozedUntil: row.snoozedUntil,
      };
      return { row: plain, record: recordOf(store, plain, remote, online) };
    });
}

/** The time, moved on at each minute and when the next snoozed row wakes (§4.5). */
export function useInboxClock(rows: readonly Recorded[] | null): Date {
  const [now, setNow] = useState(() => new Date());
  const wake = rows === null ? undefined : nextWake(rows, now);
  useEffect(() => {
    const until = wake === undefined ? 60_000 : Math.min(60_000, Math.max(0, wake - Date.now()));
    const timer = window.setTimeout(() => setNow(new Date()), until);
    return () => window.clearTimeout(timer);
  }, [now, wake]);
  return now;
}

export function useInbox(): { readonly rows: Recorded[] | null; readonly now: Date } {
  const app = useApp();
  const rows = useObserved(useCallback(() => readInbox(app), [app]));
  const clock = useInboxClock(rows);
  // A change may carry a time past the last tick (a snooze just made or ended).
  const [seen, setSeen] = useState({ rows, now: clock, clock });
  if (seen.rows !== rows || seen.clock !== clock) {
    setSeen({ rows, clock, now: new Date() });
  }
  return { rows, now: seen.now };
}

export function useUnreadCount(): number {
  const { rows, now } = useInbox();
  return rows === null ? 0 : unreadCount(rows, now);
}
