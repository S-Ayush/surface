// The Inbox (`/inbox?n=<notification>`, `G` `I`; SPEC-040 §7, PLAN-040 S6): a list of rows beside
// the issue of the chosen one. Below 768 px the list alone, and a row opens its issue's page.
//
// Focus: keys act on the focused row, or on the open one while focus is in the detail. When the row
// acted on leaves the list (delete, snooze, another device), the next one takes its place.
import { notificationState } from '@surface/domain';
import { User, WorkflowStatus } from '@surface/domain/model';
import {
  Button,
  ContextMenu,
  EmptyState,
  IconButton,
  Menu,
  Skeleton,
  type MenuEntry,
} from '@surface/ui';
import { useLocation, useNavigate } from '@tanstack/react-router';
import { Inbox, MoreHorizontal } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { shortcutsFor } from '../../command-menu/sources/shortcuts.js';
import { PageHeader } from '../../shell/PageHeader.js';
import { SplitView, useSplitNarrow } from '../../shell/SplitView.js';
import { isTypingTarget } from '../../shortcuts/engine.js';
import { useCommand, usePageScope } from '../../shortcuts/ShortcutProvider.js';
import type { CommandId } from '../../commands/catalog.js';
import { IssuePage } from '../issues/IssuePage.js';
import { projectPath } from '../planning/planning-nav.js';
import { useInboxActions } from './actions.js';
import { DisplayMenu, useInboxDisplay } from './DisplayMenu.js';
import {
  inboxEntries,
  neighbourOf,
  unreadCount,
  type InboxEntry,
  type Pinned,
} from './inbox-model.js';
import { InboxRow } from './InboxRow.js';
import { remoteRecordsFor } from './remote-records.js';
import { SnoozeMenu } from './SnoozeMenu.js';
import { useInbox } from './use-inbox.js';
import styles from './Inbox.module.css';

const ROW = 'data-inbox-row';

const hint = (command: CommandId) => {
  const keys = shortcutsFor(command)[0];
  return keys === undefined ? {} : { shortcut: keys };
};

/** Whether `Enter` is the Inbox's: on a row, or with nothing else focused. */
function onList(): boolean {
  const active = document.activeElement;
  return (
    active === null || active === document.body || active.id === 'main' || active.hasAttribute(ROW)
  );
}

export function InboxPage() {
  const app = useApp();
  const navigate = useNavigate();
  const narrow = useSplitNarrow();
  // Read from the text: the app's router never parses a query (app/router.tsx).
  const inAddress = useLocation({
    select: (location) => new URLSearchParams(location.searchStr).get('n') ?? undefined,
  });
  const selected = narrow ? undefined : inAddress;
  const { rows, now } = useInbox();
  const actions = useInboxActions();
  const [display, setDisplay] = useInboxDisplay();
  const [displayOpen, setDisplayOpen] = useState(false);
  const [focused, setFocused] = useState<string>();
  const [snoozing, setSnoozing] = useState<{ readonly id: string; readonly open: boolean }>();
  const [pinned, setPinned] = useState<Pinned>();

  const selectedRow = rows?.find((entry) => entry.row.id === selected);
  if (selectedRow !== undefined && pinned?.id !== selected) {
    setPinned({
      id: selectedRow.row.id,
      unread: notificationState(selectedRow.row, now) === 'unread',
    });
  }
  const entries =
    rows === null
      ? []
      : inboxEntries(rows, display, now, selected === undefined ? undefined : pinned);
  const ids = entries.map((entry) => entry.row.id);
  const current = entries.find((entry) => entry.row.id === selected);
  const cursorId = focused ?? selected;
  const cursor = entries.find((entry) => entry.row.id === cursorId) ?? current;
  const unread = rows === null ? 0 : unreadCount(rows, now);

  const names = useObserved(
    useCallback(() => {
      const pool = app.readyStore?.pool;
      return {
        users: Object.fromEntries(pool?.all(User).map((u) => [u.id, u.displayName]) ?? []),
        statuses: Object.fromEntries(pool?.all(WorkflowStatus).map((s) => [s.id, s.name]) ?? []),
      };
    }, [app]),
  );
  const online = useObserved(useCallback(() => app.readyStore?.connection === 'online', [app]));
  const failed = useObserved(
    useCallback(() => app.readyStore !== null && remoteRecordsFor(app.readyStore).failed, [app]),
  );

  const listRef = useRef<HTMLUListElement>(null);
  const listHadFocus = useRef(false);
  const pendingFocus = useRef<string | null>(null);
  const rowElement = (id: string) =>
    listRef.current?.querySelector<HTMLElement>(`[${ROW}="${id}"]`) ?? null;

  const select = useCallback(
    (id: string | undefined) => {
      const query = id === undefined ? '' : `?n=${encodeURIComponent(id)}`;
      void navigate({ href: `/inbox${query}`, replace: true });
    },
    [navigate],
  );

  // Where the acted-on row was, so the row now there takes over when it goes.
  const lastIndex = useRef(-1);
  const idsKey = ids.join(' ');
  useEffect(() => {
    if (rows === null || cursorId === undefined) return;
    const list = idsKey === '' ? [] : idsKey.split(' ');
    const at = list.indexOf(cursorId);
    if (at !== -1) {
      lastIndex.current = at;
      return;
    }
    const next = list[Math.min(lastIndex.current, list.length - 1)];
    if (selected === cursorId) select(next);
    setFocused(focused === cursorId ? next : undefined);
    if (next !== undefined && listHadFocus.current && onList()) pendingFocus.current = next;
  }, [rows, idsKey, cursorId, selected, focused, select]);

  useEffect(() => {
    const id = pendingFocus.current;
    if (id === null) return;
    const element = rowElement(id);
    if (element !== null) {
      pendingFocus.current = null;
      element.focus();
    }
  });

  // §7: showing a row's issue marks it read, once per event: `U` then stays until it is shown again.
  const shown = current === undefined ? '' : `${current.row.id} ${current.row.lastEventAt}`;
  const shownUnread = current?.row.readAt === null;
  const readFor = useRef('');
  useEffect(() => {
    if (readFor.current === shown) return;
    readFor.current = shown;
    const id = shown.split(' ')[0];
    if (shownUnread && id !== undefined && id !== '') actions.markRead([id], true);
  }, [shown, shownUnread, actions]);

  const openPage = (entry: InboxEntry) => {
    const { row, record } = entry;
    if (row.issueId !== null) {
      const ref = record.kind === 'issue' ? record.identifier : row.issueId;
      void navigate({ to: '/issue/$ref', params: { ref } });
    } else if (row.projectId !== null) {
      void navigate({ href: projectPath(row.projectId) });
    }
  };

  const open = (entry: InboxEntry) => {
    setFocused(entry.row.id);
    if (!narrow) {
      select(entry.row.id);
      return;
    }
    if (entry.row.readAt === null) actions.markRead([entry.row.id], true);
    openPage(entry);
  };

  const moveTo = (id: string | undefined) => {
    if (id === undefined) return;
    setFocused(id);
    if (!narrow) select(id);
    rowElement(id)?.focus();
  };
  const step = (by: 1 | -1) => {
    const at = cursor === undefined ? -1 : ids.indexOf(cursor.row.id);
    moveTo(ids[at === -1 ? 0 : at + by]);
  };

  /** Delete and snooze: the next row is chosen before this one goes (§7). */
  const leave = (id: string, act: () => void) => {
    const next = neighbourOf(ids, id);
    const hadFocus = listHadFocus.current && onList();
    act();
    setFocused(next);
    if (selected === id) select(next);
    if (hadFocus && next !== undefined) pendingFocus.current = next;
  };
  const remove = (id: string) => leave(id, () => actions.remove(id));
  const toggleRead = (entry: InboxEntry) => {
    actions.markRead([entry.row.id], entry.row.readAt === null);
  };

  const hasRead = entries.some((entry) => entry.state === 'read');
  usePageScope('inbox');
  const onRows = { level: 'page', when: () => entries.length > 0 } as const;
  const onRow = { level: 'page', when: () => cursor !== undefined } as const;
  useCommand('inbox:next', () => step(1), onRows);
  useCommand('inbox:previous', () => step(-1), onRows);
  useCommand(
    'inbox:toggle-read',
    () => {
      if (cursor !== undefined) toggleRead(cursor);
    },
    onRow,
  );
  useCommand(
    'inbox:snooze',
    () => {
      if (cursor !== undefined) setSnoozing({ id: cursor.row.id, open: true });
    },
    onRow,
  );
  useCommand(
    'inbox:delete',
    () => {
      if (cursor !== undefined) remove(cursor.row.id);
    },
    onRow,
  );
  useCommand(
    'inbox:open',
    () => {
      if (cursor !== undefined) openPage(cursor);
    },
    { level: 'page', when: () => cursor !== undefined && onList() },
  );
  useCommand('inbox:read-all', actions.readAll, { level: 'page', when: () => unread > 0 });
  useCommand('inbox:delete-read', actions.deleteRead, { level: 'page', when: () => hasRead });
  useCommand('view:display-options', () => setDisplayOpen(true), { level: 'page' });
  // `Esc` in the detail goes back to the list.
  useCommand(
    'ui:escape',
    () => {
      if (cursorId !== undefined) rowElement(cursorId)?.focus();
    },
    {
      level: 'fallback',
      when: () => cursorId !== undefined && !onList() && !isTypingTarget(document.activeElement),
    },
  );

  const itemsFor = (entry: InboxEntry): MenuEntry[] => [
    { type: 'item', label: 'Open', ...hint('inbox:open'), onSelect: () => openPage(entry) },
    {
      type: 'item',
      label: entry.row.readAt === null ? 'Mark as read' : 'Mark as unread',
      ...hint('inbox:toggle-read'),
      onSelect: () => toggleRead(entry),
    },
    {
      type: 'item',
      label: 'Snooze…',
      ...hint('inbox:snooze'),
      onSelect: () => setSnoozing({ id: entry.row.id, open: true }),
    },
    { type: 'separator' },
    {
      type: 'item',
      label: 'Delete notification',
      ...hint('inbox:delete'),
      onSelect: () => remove(entry.row.id),
    },
  ];

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === 'ArrowDown') step(1);
    else if (event.key === 'ArrowUp') step(-1);
    else if (event.key === 'Home') moveTo(ids[0]);
    else if (event.key === 'End') moveTo(ids.at(-1));
    else return;
    event.preventDefault();
  };

  const header = (
    <PageHeader
      crumbs={['Inbox']}
      title="Inbox"
      actions={
        <>
          <Menu
            align="end"
            trigger={<IconButton round aria-label="Inbox actions" icon={<MoreHorizontal />} />}
            items={[
              {
                type: 'item',
                label: 'Mark all as read',
                ...hint('inbox:read-all'),
                disabled: unread === 0,
                onSelect: actions.readAll,
              },
              {
                type: 'item',
                label: 'Delete all read',
                ...hint('inbox:delete-read'),
                disabled: !hasRead,
                onSelect: actions.deleteRead,
              },
            ]}
          />
          <DisplayMenu
            display={display}
            onChange={setDisplay}
            open={displayOpen}
            onOpenChange={setDisplayOpen}
          />
        </>
      }
    />
  );

  const list = (
    <>
      {header}
      {failed && online && (
        <div className={styles.failed} role="alert">
          <span>Couldn’t load some notifications.</span>
          <Button
            variant="ghost"
            onClick={() => {
              if (app.readyStore !== null) remoteRecordsFor(app.readyStore).refresh();
            }}
          >
            Try again
          </Button>
        </div>
      )}
      {rows === null ? (
        <div className={styles.loading} aria-busy="true" aria-label="Loading inbox">
          <Skeleton />
          <Skeleton />
          <Skeleton />
        </div>
      ) : entries.length === 0 ? (
        <div className={styles.centered}>
          <EmptyState
            icon={<Inbox />}
            title="Nothing in your inbox"
            description="Mentions, assignments and updates on issues you follow show up here."
          />
        </div>
      ) : (
        <ul
          ref={listRef}
          className={styles.rows}
          aria-label="Notifications"
          onKeyDown={onKeyDown}
          onFocus={() => {
            listHadFocus.current = true;
          }}
          onBlur={(event) => {
            const next = event.relatedTarget;
            if (next instanceof Node && !event.currentTarget.contains(next)) {
              listHadFocus.current = false;
            }
          }}
        >
          {entries.map((entry) => (
            <li key={entry.row.id}>
              <ContextMenu items={itemsFor(entry)}>
                <InboxRow
                  entry={entry}
                  actor={
                    entry.row.actorId === null
                      ? 'Surface'
                      : (names.users[entry.row.actorId] ?? 'Someone')
                  }
                  statusName={names.statuses[entry.row.entries.at(-1)?.statusId ?? '']}
                  now={now}
                  {...{ [ROW]: entry.row.id }}
                  aria-current={entry.row.id === selected ? 'true' : undefined}
                  tabIndex={entry.row.id === (cursor?.row.id ?? ids[0]) ? 0 : -1}
                  onFocus={() => setFocused(entry.row.id)}
                  onClick={() => open(entry)}
                />
              </ContextMenu>
            </li>
          ))}
        </ul>
      )}
    </>
  );

  const detail =
    current === undefined ? (
      <div className={styles.centered}>
        <EmptyState
          icon={<Inbox />}
          title={
            unread === 0
              ? 'No unread notifications'
              : `${unread} unread ${unread === 1 ? 'notification' : 'notifications'}`
          }
        />
      </div>
    ) : current.row.issueId !== null ? (
      <IssuePage
        key={current.row.issueId}
        issueRef={current.row.issueId}
        embedded={{ commentId: current.row.commentId }}
      />
    ) : (
      <div className={styles.centered}>
        <EmptyState
          icon={<Inbox />}
          title={
            current.record.kind === 'project'
              ? current.record.name
              : current.record.kind === 'document'
                ? current.record.title
                : 'Available when online'
          }
          {...(current.row.projectId === null
            ? {}
            : {
                action: (
                  <Button variant="primary" onClick={() => openPage(current)}>
                    Open project
                  </Button>
                ),
              })}
        />
      </div>
    );

  const snoozed = entries.find((entry) => entry.row.id === snoozing?.id)?.state === 'snoozed';
  return (
    <>
      <SplitView
        storageKey="surface.inbox.width"
        listLabel="Inbox"
        detailLabel="Selected notification"
        list={list}
        detail={
          // Focus in the detail leaves the keys on the open row.
          <div className={styles.detail} onFocusCapture={() => setFocused(undefined)}>
            {detail}
          </div>
        }
      />
      <SnoozeMenu
        open={snoozing?.open === true}
        snoozed={snoozed}
        onClose={() => setSnoozing((was) => (was === undefined ? was : { ...was, open: false }))}
        onClosed={() => {
          const id = pendingFocus.current ?? focused;
          if (id !== undefined) rowElement(id)?.focus();
        }}
        onPick={(until) => {
          const id = snoozing?.id;
          if (id === undefined) return;
          if (until === null) actions.snooze(id, null);
          else leave(id, () => actions.snooze(id, until));
        }}
      />
    </>
  );
}
