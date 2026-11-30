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
} from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { PageHeader } from '../../shell/PageHeader.js';
import { useCommand } from '../../shortcuts/ShortcutProvider.js';
import { resolveFocus } from '../issues/focus-model.js';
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

/** The user is typing in a field, or a dialog is open: the page doesn't take focus from them. */
function userIsBusy(): boolean {
  const active = document.activeElement;
  const typing =
    active instanceof HTMLElement &&
    (active.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName));
  return typing || document.querySelector('[role="dialog"], [role="alertdialog"]') !== null;
}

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
  // (focus-model `resolveFocus`). Derived during render from the previous order.
  const [focusState, setFocus] = useState<Focus>({ id: null, order: [] });
  if (focusState.order !== memberIds) {
    setFocus({ id: resolveFocus(focusState.order, memberIds, focusState.id), order: memberIds });
  }
  const focus = focusState.id;
  const focusedIndex = focus === null ? -1 : items.findIndex((item) => item.id === focus);
  const setFocusedId = (id: string | null) => {
    setFocus({ id, order: memberIds });
  };

  // Whether DOM focus is (or was, until something else took it) inside the grid: the `list`
  // shortcuts act only there (shortcuts §2).
  const inList = useRef(false);

  // On arrival the first member takes focus, so `J`/`K` work at once (as IssueList does), unless
  // the user is typing or a dialog is open, or has already chosen a row. Members that load later
  // get the same one chance; after that focus is only ever the user's. `claim` is the member the
  // page itself focused, so the effect below knows to move DOM focus to it.
  const [arrived, setArrived] = useState(false);
  const [claim, setClaim] = useState<string | null>(null);
  if (!arrived && memberIds.length > 0) {
    setArrived(true);
    const first = memberIds[0] ?? null;
    if (focus === null && first !== null && !userIsBusy()) {
      setFocus({ id: first, order: memberIds });
      setClaim(first);
    }
  }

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
    if (focusedIndex < 0) return;
    if (claim !== null && claim === focus) inList.current = true;
    if (!inList.current) return;
    listRef.current?.scrollToIndex(focusedIndex);
    const element = grid.current?.querySelector<HTMLElement>(
      `[role="row"][aria-rowindex="${String(focusedIndex + 1)}"]`,
    );
    if (element !== null && element !== undefined && element !== document.activeElement) {
      element.focus({ preventScroll: true });
    }
  }, [focus, focusedIndex, claim]);

  // The last row went away under the user's focus (a live removal): the filter takes it. Someone
  // typing in the filter already has it there, and `inList` is false.
  const noRows = memberIds.length === 0;
  useEffect(() => {
    if (!noRows || !inList.current) return;
    const active = document.activeElement;
    if (active === null || active === document.body) filterRef.current?.focus();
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

  const hasHeading = items.some((item) => item.kind === 'heading');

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
      <MemberRow
        key={item.id}
        rowIndex={index + 1}
        name={member.name}
        displayName={member.displayName}
        email={member.email}
        avatarUrl={member.avatarUrl}
        admin={member.admin}
        deactivated={!member.active}
        teams={member.teams}
        level={hasHeading ? 2 : 1}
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
      setClaim(null);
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
