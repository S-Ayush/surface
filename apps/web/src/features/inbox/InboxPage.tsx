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
  toast,
  VirtualList,
  type MenuEntry,
  type VirtualListHandle,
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
import { readNotifications, useInboxActions } from './actions.js';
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
import { useVisible } from './use-read-on-open.js';
import styles from './Inbox.module.css';

const ROW = 'data-inbox-row';

/** Two lines and the gap under them (`Inbox.module.css` `.cell`). */
const ROW_HEIGHT = 52;
const rowHeight = () => ROW_HEIGHT;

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

export const INBOX_READ_AFTER_MS = 500;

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
  // The open row menu. The list reuses elements by index, so the menu is tied to the row's id.
  const [menuRow, setMenuRow] = useState<{ readonly index: number; readonly id: string }>();
  /**
   * The row the last row menu acted on, or the one that replaced it. The menu gives focus back to
   * the element it opened on, which may show another row by then; `closed` says to correct that,
   * until the person does something else.
   */
  const afterMenu = useRef<{ id: string; closed: boolean } | null>(null);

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

  const listRef = useRef<VirtualListHandle>(null);
  const root = useRef<HTMLDivElement>(null);
  const emptyRef = useRef<HTMLDivElement>(null);
  /** Focus was last in the list or the detail (or a menu of theirs), not elsewhere in the app. */
  const hadFocus = useRef(false);
  /** The row to focus once it is on screen; `''` for the empty state. */
  const pendingFocus = useRef<string | null>(null);
  const rowElement = (id: string) =>
    root.current?.querySelector<HTMLElement>(`[${ROW}="${id}"]`) ?? null;

  const select = useCallback(
    (id: string | undefined) => {
      const query = id === undefined ? '' : `?n=${encodeURIComponent(id)}`;
      // Without `resetScroll: false` the router puts the list back where it was on the last row
      // change, which undoes the scroll to the row just chosen.
      void navigate({ href: `/inbox${query}`, replace: true, resetScroll: false });
    },
    [navigate],
  );

  const applyFocus = useCallback(() => {
    const id = pendingFocus.current;
    if (id === null) return;
    const element =
      id === ''
        ? emptyRef.current
        : (root.current?.querySelector<HTMLElement>(`[${ROW}="${id}"]`) ?? null);
    if (element === null) return;
    element.focus();
    // A closing menu or dialog may move focus after this: look once more.
    window.setTimeout(() => {
      if (pendingFocus.current !== id) return;
      pendingFocus.current = null;
      const active = document.activeElement;
      if (active === null || active === document.body) element.focus();
    }, 0);
  }, []);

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
    // Removed from elsewhere: focus was on the row or its detail, which are gone.
    const active = document.activeElement;
    if (hadFocus.current && (active === null || active === document.body || onList())) {
      pendingFocus.current = next ?? '';
    }
  }, [rows, idsKey, cursorId, selected, focused, select]);

  // The virtual list reuses elements by index: keep focus on the same row after a re-sort.
  const cursorIndex = cursor === undefined ? -1 : ids.indexOf(cursor.row.id);
  useEffect(() => {
    const active = document.activeElement;
    if (cursor === undefined || pendingFocus.current !== null) return;
    const on = active?.getAttribute(ROW);
    if (on === null || on === undefined || on === cursor.row.id) return;
    listRef.current?.scrollToIndex(cursorIndex);
    rowElement(cursor.row.id)?.focus({ preventScroll: true });
  }, [idsKey, cursorIndex]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const id = pendingFocus.current;
    if (id === null) return;
    if (id !== '') listRef.current?.scrollToIndex(ids.indexOf(id));
    applyFocus();
  });

  // §7: a row that stays open is marked read, once per event: `U` then stays until it is shown
  // again. Not one passed by, not in a hidden window, and not a snoozed one (AC-6).
  const shown = current === undefined ? '' : `${current.row.id} ${current.row.lastEventAt}`;
  const shownUnread = current?.row.readAt === null;
  const shownSnoozed = current?.state === 'snoozed';
  const visible = useVisible();
  const readFor = useRef('');
  useEffect(() => {
    if (shown === '') readFor.current = '';
    if (readFor.current === shown) return;
    if (!shownUnread || shownSnoozed) {
      readFor.current = shown;
      return;
    }
    if (!visible) return;
    const timer = window.setTimeout(() => {
      readFor.current = shown;
      actions.markRead([shown.split(' ')[0] ?? ''], true);
    }, INBOX_READ_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [shown, shownUnread, shownSnoozed, visible, actions]);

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
    if (entry.state === 'unread') actions.markRead([entry.row.id], true);
    openPage(entry);
  };

  const moveTo = (id: string | undefined) => {
    if (id === undefined) return;
    // A choice made since the row menu closed: focus no longer goes back to the menu's row.
    afterMenu.current = null;
    setFocused(id);
    if (!narrow) select(id);
    const element = rowElement(id);
    // Scrolled out of the window: focused once it is rendered.
    if (element === null) pendingFocus.current = id;
    else {
      listRef.current?.scrollToIndex(ids.indexOf(id));
      element.focus();
    }
  };
  const step = (by: 1 | -1) => {
    const at = cursor === undefined ? -1 : ids.indexOf(cursor.row.id);
    moveTo(ids[at === -1 ? 0 : at + by]);
  };

  /** Delete and snooze: the next row is chosen, and focused, before this one goes (§7). */
  const leave = (id: string, act: () => void) => {
    const next = neighbourOf(ids, id);
    if (afterMenu.current?.id === id) {
      afterMenu.current = next === undefined ? null : { ...afterMenu.current, id: next };
    }
    pendingFocus.current = next ?? '';
    act();
    setFocused(next);
    if (selected === id) select(next);
  };
  const remove = (id: string) => leave(id, () => actions.remove(id));
  const toggleRead = (entry: InboxEntry) => {
    actions.markRead([entry.row.id], entry.row.readAt === null);
  };

  // From every row, shown or not: "Show read" off hides what this deletes.
  const readCount =
    rows === null
      ? 0
      : rows.filter(
          (entry) => entry.record.kind !== 'hidden' && notificationState(entry.row, now) === 'read',
        ).length;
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
  useCommand('inbox:delete-read', () => actions.deleteRead(readCount), {
    level: 'page',
    when: () => readCount > 0,
  });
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

  const gone = () => toast({ message: 'That notification is no longer in the list.' });
  const itemsFor = (id: string): MenuEntry[] => {
    const entry = entries.find((one) => one.row.id === id);
    const run = (act: (entry: InboxEntry) => void) => () => {
      if (entry === undefined) gone();
      else act(entry);
    };
    return [
      { type: 'item', label: 'Open', ...hint('inbox:open'), onSelect: run(openPage) },
      {
        type: 'item',
        label: entry?.row.readAt === null ? 'Mark as read' : 'Mark as unread',
        ...hint('inbox:toggle-read'),
        onSelect: run(toggleRead),
      },
      {
        type: 'item',
        label: 'Snooze…',
        ...hint('inbox:snooze'),
        onSelect: run(() => setSnoozing({ id, open: true })),
      },
      { type: 'separator' },
      {
        type: 'item',
        label: 'Delete notification',
        ...hint('inbox:delete'),
        onSelect: run(() => remove(id)),
      },
    ];
  };

  const onMenu = (index: number, id: string, open: boolean) => {
    if (open) {
      afterMenu.current = { id, closed: false };
      setMenuRow({ index, id });
      return;
    }
    setMenuRow(undefined);
    if (afterMenu.current !== null) afterMenu.current.closed = true;
  };

  const onRowFocus = (id: string) => {
    const wanted = afterMenu.current;
    if (wanted?.closed === true && wanted.id !== id) {
      const element = rowElement(wanted.id);
      if (element !== null) {
        element.focus();
        return;
      }
    }
    setFocused(id);
  };
  const forgetMenu = () => {
    if (afterMenu.current?.closed === true) afterMenu.current = null;
  };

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
                label:
                  readCount === 0 ? 'Delete all read' : `Delete ${readNotifications(readCount)}`,
                ...hint('inbox:delete-read'),
                disabled: readCount === 0,
                onSelect: () => actions.deleteRead(readCount),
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
        <div ref={emptyRef} tabIndex={-1} className={styles.centered}>
          <EmptyState
            icon={<Inbox />}
            title="Nothing in your inbox"
            description="Mentions, assignments and updates on issues you follow show up here."
          />
        </div>
      ) : (
        <div className={styles.rows} onKeyDown={onKeyDown}>
          <VirtualList
            ref={listRef}
            aria-label="Notifications"
            count={entries.length}
            itemHeight={rowHeight}
            pinnedIndex={cursorIndex === -1 ? null : cursorIndex}
            renderItem={({ index, style, tabIndex }) => {
              const entry = entries[index];
              if (entry === undefined) return null;
              return (
                <div key={index} role="row" aria-rowindex={index + 1} style={style}>
                  <div role="gridcell" className={styles.cell}>
                    <ContextMenu
                      items={itemsFor(menuRow?.index === index ? menuRow.id : entry.row.id)}
                      onOpenChange={(open) => onMenu(index, entry.row.id, open)}
                    >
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
                        tabIndex={tabIndex}
                        onFocus={() => onRowFocus(entry.row.id)}
                        onClick={() => open(entry)}
                      />
                    </ContextMenu>
                  </div>
                </div>
              );
            }}
          />
        </div>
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
      <div
        ref={root}
        className={styles.root}
        onKeyDownCapture={forgetMenu}
        onPointerDownCapture={forgetMenu}
        onFocus={() => {
          hadFocus.current = true;
        }}
        onBlur={(event) => {
          // To somewhere else; a removed element or a click on nothing names no target.
          const to = event.relatedTarget;
          if (to instanceof Node && !event.currentTarget.contains(to)) hadFocus.current = false;
        }}
      >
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
      </div>
      <SnoozeMenu
        open={snoozing?.open === true}
        snoozed={snoozed}
        onClose={() => setSnoozing((was) => (was === undefined ? was : { ...was, open: false }))}
        onClosed={() => {
          if (pendingFocus.current !== null) applyFocus();
          else if (focused !== undefined) rowElement(focused)?.focus();
        }}
        onPick={(until) => {
          const id = snoozing?.id;
          if (id === undefined) return;
          if (!ids.includes(id)) {
            gone();
            return;
          }
          if (until === null) actions.snooze(id, null);
          else leave(id, () => actions.snooze(id, until));
        }}
      />
    </>
  );
}
