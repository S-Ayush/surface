// The members directory, `/members` (SPEC-023 §3.7 items 1 and 2; PLAN-023 S21): every user from
// the replica, so it is instant and works offline. A search field filters locally; `J`/`K` move
// and `Enter` opens the member through `onOpen`, which S22 supplies with the profile route (no
// link goes to a page that doesn't exist yet). An Admin sees "Manage members". Settings → Members
// stays Admin-only (features/members).
import { TeamMembership, Team, User } from '@surface/domain/model';
import {
  Button,
  EmptyState,
  GROUP_HEADER_HEIGHT,
  Input,
  MemberRow,
  ROW_HEIGHT,
  ROW_HEIGHT_COMPACT,
  VirtualList,
  type VirtualItemProps,
  type VirtualListHandle,
} from '@surface/ui';
import { useNavigate } from '@tanstack/react-router';
import { Search, UserX } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FocusEvent,
  type ReactNode,
} from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { PageHeader } from '../../shell/PageHeader.js';
import { isTypingTarget } from '../../shortcuts/engine.js';
import { useCommand } from '../../shortcuts/ShortcutProvider.js';
import { keyShowsFocus, resolveFocus } from '../issues/focus-model.js';
import { useContextMenu } from '../context-menu/use-context-menu.js';
import { useFavorite } from '../favorites/FavoriteButton.js';
import styles from './directory.module.css';
import {
  directoryItems,
  directoryMembers,
  filterMembers,
  noMatchText,
  type DirectoryMember,
} from './model.js';

const COMPACT_QUERY = '(max-width: 767.98px)';

function subscribeCompact(onChange: () => void): () => void {
  if (typeof window.matchMedia !== 'function') return () => undefined;
  const query = window.matchMedia(COMPACT_QUERY);
  query.addEventListener('change', onChange);
  return () => {
    query.removeEventListener('change', onChange);
  };
}

/** Below 768 px rows are compact (NFR-20). */
function useCompact(): boolean {
  return useSyncExternalStore(
    subscribeCompact,
    () => typeof window.matchMedia === 'function' && window.matchMedia(COMPACT_QUERY).matches,
    () => false,
  );
}

export type DirectoryPageProps = {
  /** Opens a member's profile (S22). Absent until the profile route exists. */
  onOpen?: (member: DirectoryMember) => void;
};

/**
 * A dialog or menu is open: focus is theirs, and they give it back when they close. This reads the
 * roles in the DOM, not `overlayManager.topLayer()`: the layer unregisters when a close begins and
 * focus goes back at that moment (packages/ui overlays/layer.tsx `restoreFocusNow`), while the
 * content stays mounted for the exit. The DOM role is what outlives that hand-back, so the page
 * doesn't take focus until the content is gone. It also covers a menu that isn't a layer.
 */
const overlayOpen = () =>
  document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]') !== null;

/** What the page knows about how it was opened, to decide whether it may take focus (once). */
type Arrival = {
  done: boolean;
  /** The element that had focus when the page mounted (a sidebar link, or the body). */
  mountFocus: Element | null;
  /** An overlay (the command menu) was open at mount: whatever it hands focus back to is fine. */
  overlayAtMount: boolean;
};

type Focus = { readonly id: string | null; readonly order: readonly string[] };

export function DirectoryPage({ onOpen }: DirectoryPageProps) {
  const app = useApp();
  const navigate = useNavigate();
  const compact = useCompact();
  const listRef = useRef<VirtualListHandle>(null);
  const grid = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [showFocus, setShowFocus] = useState(false);

  const people = useObserved(
    useCallback(() => {
      const store = app.readyStore;
      const viewer = app.session?.userId;
      if (store === null || viewer === undefined) return null;
      return directoryMembers(
        store.pool.all(User),
        store.pool.all(Team),
        store.pool.all(TeamMembership),
        viewer,
      );
    }, [app]),
  );
  const isAdmin = useObserved(useCallback(() => app.isAdmin() === true, [app]));

  const active = useMemo(() => filterMembers(people?.active ?? [], query), [people, query]);
  const deactivated = useMemo(
    () => filterMembers(people?.deactivated ?? [], query),
    [people, query],
  );
  const items = useMemo(() => directoryItems(active, deactivated), [active, deactivated]);
  const memberIds = useMemo(
    () => items.flatMap((item) => (item.kind === 'member' ? [item.id] : [])),
    [items],
  );
  // Focus is an id, so it follows its member across live re-sorts; when the member leaves (a live
  // removal, the filter), the neighbour at the same position takes it, as in the issue lists
  // (focus-model `resolveFocus`). Derived during render from the previous order. Until the user
  // chooses a row the first member stands in for it (the tab stop, `J`/`K`'s starting point).
  const [focusState, setFocus] = useState<Focus>({ id: null, order: [] });
  if (focusState.order !== memberIds) {
    setFocus({ id: resolveFocus(focusState.order, memberIds, focusState.id), order: memberIds });
  }
  const focus = focusState.id ?? memberIds[0] ?? null;
  const focusedIndex = focus === null ? -1 : items.findIndex((item) => item.id === focus);
  const setFocusedId = (id: string | null) => {
    setFocus({ id, order: memberIds });
  };

  // Whether DOM focus is (or was, until the user took it elsewhere) inside the grid: the `list`
  // shortcuts act only there (shortcuts §2).
  const inList = useRef(false);
  const focusRow = useCallback((index: number) => {
    listRef.current?.scrollToIndex(index);
    const element = grid.current?.querySelector<HTMLElement>(
      `[role="row"][aria-rowindex="${String(index + 1)}"]`,
    );
    if (element !== null && element !== undefined && element !== document.activeElement) {
      element.focus({ preventScroll: true });
    }
  }, []);
  const firstIndex = useRef(-1);
  useEffect(() => {
    firstIndex.current = items.findIndex((item) => item.kind === 'member');
  }, [items]);

  // How the page was opened, and the user's own moves before the members are there. A pointer
  // press anywhere is a choice (also on an empty area): the page won't take focus after it, and a
  // press outside the grid stops later updates pulling focus back to a row. The focus ring shows
  // after a key and hides after a press, as in the issue lists.
  const arrival = useRef<Arrival>({ done: false, mountFocus: null, overlayAtMount: false });
  useEffect(() => {
    const a = arrival.current;
    a.mountFocus = document.activeElement;
    a.overlayAtMount = overlayOpen();
    const onPointer = (event: PointerEvent) => {
      a.done = true;
      setShowFocus(false);
      const target = event.target;
      if (!(target instanceof Node && (grid.current?.contains(target) ?? false))) {
        inList.current = false;
      }
    };
    const onKey = (event: KeyboardEvent) => {
      // Tab is the user choosing where focus goes, unless it is inside an open dialog or menu.
      if (event.key === 'Tab' && !overlayOpen()) a.done = true;
      const target = event.target;
      const inListOrBody =
        target === document.body ||
        (target instanceof Node && (grid.current?.contains(target) ?? false));
      const shows = keyShowsFocus({
        key: event.key,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        inListOrBody,
        editable: isTypingTarget(target),
      });
      if (shows) setShowFocus(true);
    };
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, []);

  // Once the members are there (at mount, or later), the first one takes DOM focus so `J`/`K` work
  // at once, as in IssueList, but only if nothing else has it: the element that had focus when the
  // page mounted still does, or the body (a removed element, a click on an empty area before the
  // press listener ran, a fresh page). Not while the user types, and not while a dialog or menu is
  // open: then it waits, and tries again when the overlay is gone, since overlays give focus back
  // to what had it. Whatever the answer, it is asked only once.
  const ready = memberIds.length > 0;
  useEffect(() => {
    const a = arrival.current;
    if (!ready || a.done) return;
    let observer: MutationObserver | undefined;
    const attempt = () => {
      if (a.done || overlayOpen()) return;
      a.done = true;
      observer?.disconnect();
      document.removeEventListener('focusin', attempt);
      const holder = document.activeElement;
      const free =
        holder === null || holder === document.body || holder === a.mountFocus || a.overlayAtMount;
      if (!free || isTypingTarget(holder) || firstIndex.current < 0) return;
      inList.current = true;
      focusRow(firstIndex.current);
    };
    attempt();
    if (!a.done) {
      observer = new MutationObserver(attempt);
      observer.observe(document.body, { childList: true, subtree: true });
      document.addEventListener('focusin', attempt);
    }
    return () => {
      observer?.disconnect();
      document.removeEventListener('focusin', attempt);
    };
  }, [ready, focusRow]);

  const move = (delta: 1 | -1) => {
    if (memberIds.length === 0) return;
    const at = focus === null ? -1 : memberIds.indexOf(focus);
    const next = Math.min(memberIds.length - 1, Math.max(0, at + delta));
    inList.current = true;
    setShowFocus(true);
    setFocusedId(memberIds[next] ?? null);
  };
  useCommand('list:next', () => {
    move(1);
  });
  useCommand('list:previous', () => {
    move(-1);
  });
  useCommand('list:open', () => {
    const item = items.find((candidate) => candidate.id === focus);
    if (item?.kind === 'member') onOpen?.(item.member);
  });

  // DOM focus follows the focused member when that changes (a key, or a neighbour taking over),
  // and when the member moves to another position, as in IssueList. It doesn't depend on `items`,
  // so an update that leaves the focused member where it is neither scrolls nor moves focus.
  useEffect(() => {
    if (focusedIndex < 0 || !inList.current) return;
    focusRow(focusedIndex);
  }, [focus, focusedIndex, focusRow]);

  // The last row went away under the user's focus (a live removal): the filter takes it. Someone
  // typing in the filter already has it there, and `inList` is false.
  const noRows = memberIds.length === 0;
  useEffect(() => {
    if (!noRows || !inList.current) return;
    const holder = document.activeElement;
    if (holder === null || holder === document.body) filterRef.current?.focus();
    inList.current = false;
  }, [noRows]);

  const itemHeight = useCallback(
    (index: number) =>
      items[index]?.kind === 'heading'
        ? GROUP_HEADER_HEIGHT
        : compact
          ? ROW_HEIGHT_COMPACT
          : ROW_HEIGHT,
    [items, compact],
  );
  const isHeader = useCallback((index: number) => items[index]?.kind === 'heading', [items]);

  const headingIndex = items.findIndex((item) => item.kind === 'heading');

  if (people === null) return <PageHeader crumbs={['Members']} title="Members" />;

  const renderItem = ({ index, style, tabIndex }: VirtualItemProps) => {
    const item = items[index];
    if (item === undefined) return null;
    if (item.kind === 'heading') {
      return (
        <div
          key={item.id}
          role="row"
          aria-rowindex={index + 1}
          aria-level={1}
          aria-label={`${item.label}, ${String(item.count)}`}
          className={styles.heading}
          style={style}
        >
          <span role="gridcell">{item.label}</span>
          <span role="gridcell" className={styles.headingCount}>
            {item.count}
          </span>
        </div>
      );
    }
    const { member } = item;
    return (
      <DirectoryRowMenu
        key={item.id}
        member={member}
        {...(onOpen === undefined
          ? {}
          : {
              onOpen: () => {
                onOpen(member);
              },
            })}
      >
        {(contextMenu) => (
          <MemberRow
            {...contextMenu}
            rowIndex={index + 1}
            name={member.name}
            displayName={member.displayName}
            email={member.email}
            avatarUrl={member.avatarUrl}
            admin={member.admin}
            deactivated={!member.active}
            teams={member.teams}
            // The heading is level 1: members above it are level 1 too, those under it level 2.
            level={headingIndex >= 0 && index > headingIndex ? 2 : 1}
            compact={compact}
            focused={item.id === focus}
            showFocus={showFocus}
            tabIndex={tabIndex}
            style={style}
            {...(onOpen === undefined
              ? {}
              : {
                  onOpen: () => {
                    setFocusedId(item.id);
                    onOpen(member);
                  },
                })}
          />
        )}
      </DirectoryRowMenu>
    );
  };

  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    inList.current = true;
    const rowIndex = event.target.closest('[role="row"]')?.getAttribute('aria-rowindex');
    const id =
      rowIndex === null || rowIndex === undefined ? undefined : items[Number(rowIndex) - 1]?.id;
    if (id !== undefined && memberIds.includes(id)) setFocusedId(id);
  };
  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    // A null target is the row being removed or the window losing focus: not a decision.
    const next = event.relatedTarget;
    if (next !== null && !event.currentTarget.contains(next)) {
      inList.current = false;
    }
  };

  const empty = items.length === 0;
  const nobody = people.active.length + people.deactivated.length === 0;
  return (
    <>
      <PageHeader
        crumbs={['Members']}
        title="Members"
        actions={
          isAdmin ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                void navigate({ to: '/settings/members' });
              }}
            >
              Manage members
            </Button>
          ) : undefined
        }
      />
      <div className={styles.area}>
        <div className={styles.search}>
          <Input
            ref={filterRef}
            type="search"
            label="Filter members"
            placeholder="Filter by name or email…"
            prefix={<Search aria-hidden="true" />}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
            }}
          />
        </div>
        {empty ? (
          <div className={styles.empty}>
            <EmptyState icon={<UserX />} title={nobody ? 'No members yet' : noMatchText(query)} />
          </div>
        ) : (
          <div
            ref={grid}
            className={styles.list}
            data-shortcut-scope="list"
            onFocus={onFocus}
            onBlur={onBlur}
          >
            <VirtualList
              ref={listRef}
              aria-label="Members"
              count={items.length}
              itemHeight={itemHeight}
              isHeader={isHeader}
              renderItem={renderItem}
              pinnedIndex={focusedIndex < 0 ? null : focusedIndex}
            />
          </div>
        )}
      </div>
    </>
  );
}

/** A member's right-click menu (SPEC-023 §3.7): Admin actions stay in Settings. */
function DirectoryRowMenu({
  member,
  onOpen,
  children,
}: {
  member: DirectoryMember;
  onOpen?: () => void;
  children: (attributes: ReturnType<typeof useContextMenu>) => ReactNode;
}) {
  const favorite = useFavorite({ user: member.id });
  return children(
    useContextMenu(
      'member',
      member.name,
      [
        ...(onOpen === undefined
          ? []
          : [{ type: 'item' as const, label: 'Open profile', onSelect: onOpen }]),
        {
          type: 'item',
          label: favorite.id === null ? 'Add to favorites' : 'Remove favorite',
          onSelect: favorite.toggle,
        },
      ],
      member.id,
    ),
  );
}
