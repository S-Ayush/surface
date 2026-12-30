// The virtualised issue list that the team list and My issues share (SPEC-012 §3.3, §7.4): a
// treegrid of group headers and rows, one roving focus, the `list` scope keys, the row menu frame
// and focus memory. The page decides which groups it shows (`useIssueRows`) and what surrounds it.
import { IssueFavoriteCommand } from '../favorites/FavoriteButton.js';
import { PeekHost, usePointerPlace } from './Peek.js';
import { DragPreview } from '../views/DragPreview.js';
import {
  isManual,
  runMove,
  say,
  selectionItems,
  tooMany,
  useMoveCommands,
  type MoveCells,
  type MoveItem,
} from '../views/move-commands.js';
import type { BoardCell } from '../views/drop-resolve.js';
import { useIssueDrag, type DropHit } from '../views/useBoardDrag.js';
import type { ListScope } from './list-model.js';
import type { ViewState } from '@surface/domain';
import { useSyncStore } from '@surface/sync-react';
import { issuePath } from '@surface/domain';
import { User } from '@surface/domain/model';
import {
  Checkbox,
  ContextMenu,
  GROUP_HEADER_HEIGHT,
  GroupHeader,
  IssueRow,
  ROW_HEIGHT,
  ROW_HEIGHT_COMPACT,
  StatusIcon,
  VirtualList,
  toast,
  type IssueRowColumn,
  type MenuEntry,
  type VirtualItemProps,
  type VirtualListHandle,
} from '@surface/ui';
import { usePrefetchContent, usePrefetchOnHover } from '@surface/sync-react';
import { useNavigate } from '@tanstack/react-router';
import {
  ArchiveRestore,
  Calendar,
  Copy,
  Gauge,
  SignalHigh,
  Tag,
  Trash2,
  User as UserIcon,
  CircleDot,
} from 'lucide-react';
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
import { useCommandContext } from '../../command-menu/context.js';
import { BulkBar } from './BulkBar.js';
import type { CommandId } from '../../commands/catalog.js';
import { isTypingTarget } from '../../shortcuts/engine.js';
import { useCommand, useCommandRegistry } from '../../shortcuts/ShortcutProvider.js';
import { RESTORE_NEEDS_NETWORK, restoreIssue } from '../archive/restore-flow.js';
import {
  restorable,
  useLifecycleCommands,
  type LifecycleSubject,
} from '../archive/useLifecycleCommands.js';
import { announce } from './announcer.js';
import { browserStorage, readCollapse, writeCollapse } from './collapse-state.js';
import {
  EDIT_TITLE_STATE_KEY,
  INITIAL_MODALITY,
  LIST_SOURCE_STATE_KEY,
  focusIsVisible,
  focusMemory,
  keyShowsFocus,
  modalityAfter,
  resolveFocus,
  type InputModality,
  type IssueListSource,
} from './focus-model.js';
import { openComposerWith } from './composer-request.js';
import {
  clear as clearSelection,
  dropKeptSelection,
  extendTo,
  keepSelection,
  retain,
  selectAll,
  selectGroup,
  takeSelection,
  toggle,
  type SelectableRow,
  type Selection,
} from './selection.js';
import { readIssueFacts, type PickerKind } from './issue-pickers.js';
import { shortcutsFor } from '../../command-menu/sources/shortcuts.js';
import { COPY_ITEMS, planCopy, runCopy } from './copy-actions.js';
import { askDelete } from './delete-flow.js';
import { openPicker } from './pickers/picker-request.js';
import { useIssueCommands, type IssueSubject } from './useIssueCommands.js';
import styles from './IssueList.module.css';
import {
  allGroups,
  flattenGroups,
  isCollapsed,
  orderedIssueIds,
  type CollapseState,
  type ListGroup,
  type ListItem,
  type ListRow,
} from './list-model.js';

export type IssueListProps = {
  /** Names the grid: "Issues in ENG". */
  ariaLabel: string;
  /** Focus memory and collapse state live under this key (the route, plus the tab). */
  listKey: string;
  /** The list's own address: where `Esc` on the issue page comes back to. */
  href: string;
  groups: readonly ListGroup[];
  /** The properties rows show (SPEC-020 §3.8). Absent: the M1 set. */
  columns?: readonly IssueRowColumn[];
  /** Set where rows can be dragged and moved by key (SPEC-020 §3.6, §3.7). */
  move?: { readonly scope: ListScope; readonly viewState: ViewState };
  /**
   * The archive page (SPEC-015 §3.3; PLAN-015 S4): a flat list of rows read from the server, whose
   * menu has Copy › and Restore and nothing else.
   */
  archive?: ArchiveListOptions;
  /** Where a team uses estimates: what group headers count, and the click that changes it. */
  groupCount?: { readonly mode: 'issues' | 'estimate'; readonly toggle: () => void };
  /** The list replaces a "nothing matches" state (`useListReturns`): it takes no focus. */
  returning?: boolean;
};

export type ArchiveListOptions = {
  /** What the server said about a row: its lifecycle, and when it was deleted. */
  readonly subjectOf: (issueId: string) => LifecycleSubject | undefined;
  /** The list scrolled near its last row: the next page (pages of 50, §3.3 item 4). */
  readonly onEndReached?: () => void;
};

/** Rows from the end at which the archive list asks for the next page. */
const END_REACHED_ROWS = 10;
const NOTHING: readonly string[] = [];

/** Restore (`#`) and Permanently delete… for the archive list's focused row (PLAN-015 S4). */
function ArchiveRowCommands({
  subject,
  onOverlayClosed,
}: {
  subject: () => LifecycleSubject | undefined;
  onOverlayClosed: () => void;
}) {
  useLifecycleCommands(subject, { onOverlayClosed, needsNetwork: true });
  return null;
}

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

/**
 * Makes the focused row the command target (`Mod+K`'s context chip and property commands), while
 * it is mounted. A component, not a hook call in the list: a header has focus too, and then the
 * page's own target (the team) must stay.
 */
function RowTarget({ id, label }: { id: string; label: string }) {
  useCommandContext({ kind: 'issue', ids: [id], label }, 'focus');
  return null;
}

/**
 * The selection is the command target while there is one (PLAN-022 S15): the context chip reads
 * "12 selected issues" and the property commands change all of them. Above the focused row's target.
 */
function SelectionTarget({ ids }: { ids: readonly string[] }) {
  useCommandContext(
    {
      kind: 'issues',
      ids,
      label: ids.length === 1 ? '1 selected issue' : `${String(ids.length)} selected issues`,
    },
    'selection',
  );
  return null;
}

/**
 * The new line of a focused row whose issue moved to another group; focus follows it. Under Label
 * grouping the copy that wasn't there before is the one that moved.
 */
function movedRow(
  id: string | null,
  ids: readonly string[],
  before: readonly string[],
): string | undefined {
  if (id === null || id.startsWith('group:') || ids.includes(id)) return undefined;
  const issueId = id.slice(id.lastIndexOf('#') + 1);
  const copies = ids.filter((key) => key === issueId || key.endsWith(`#${issueId}`));
  return copies.find((key) => !before.includes(key)) ?? copies[0];
}

/**
 * The row to open with. The issue focused in either layout of this page wins (SPEC-020 §3.2), on
 * the copy this list was left on if that is one of its own.
 */
function openingFocus(
  href: string,
  listKey: string,
  items: readonly ListItem[],
  ids: readonly string[],
): string | null {
  const own = focusMemory.restore(listKey, ids);
  const issueId = focusMemory.recall(`issue:${href}`)?.focusedId;
  const of = (item: ListItem) => item.kind === 'row' && item.row.issueId === issueId;
  if (items.some((item) => item.id === own && of(item))) return own;
  return items.find(of)?.id ?? own;
}

type Focus = { readonly id: string | null; readonly order: readonly string[] };

export function IssueList(props: IssueListProps) {
  const {
    ariaLabel,
    listKey,
    href,
    groups,
    columns,
    archive,
    groupCount,
    returning = false,
    move: moving,
  } = props;
  const store = useSyncStore();
  const manual = moving !== undefined && isManual(moving.viewState);
  const app = useApp();
  const commands = useCommandRegistry();
  const navigate = useNavigate();
  const compact = useCompact();
  const listRef = useRef<VirtualListHandle>(null);
  const hasFocus = useRef(false);
  const scrollTop = useRef(0);

  const [collapse, setCollapse] = useState<CollapseState>(() =>
    readCollapse(browserStorage(), listKey),
  );
  const flat = archive !== undefined;
  const items = useMemo(() => flattenGroups(groups, collapse, !flat), [groups, collapse, flat]);
  const ids = useMemo(() => items.map((item) => item.id), [items]);

  // SPEC-011 §5.4: the content of the rows on screen is prefetched once they stay 200 ms, and a
  // row's when the pointer rests on it, so opening an issue reads the replica.
  const [range, setRange] = useState<readonly [number, number]>([0, 0]);
  const onRangeChange = useCallback((start: number, end: number) => {
    setRange((before) => (before[0] === start && before[1] === end ? before : [start, end]));
  }, []);
  const shown = useMemo(
    () =>
      items
        .slice(range[0], range[1])
        .flatMap((item) => (item.kind === 'row' ? [item.row.issueId] : [])),
    [items, range],
  );
  // Not on the archive page: the replica stores content only of issues it holds (SPEC-011 §5.3).
  usePrefetchContent(flat ? NOTHING : shown);
  const onEndReached = archive?.onEndReached;
  const nearEnd = items.length > 0 && range[1] >= items.length - END_REACHED_ROWS;
  useEffect(() => {
    if (nearEnd) onEndReached?.();
  }, [nearEnd, items.length, onEndReached]);
  const hover = usePrefetchOnHover();
  const pointerPlace = usePointerPlace();

  // Focus is an id, so it follows its issue across live re-sorts (E1) and, when the issue leaves,
  // moves to its neighbour (E2). Derived during render from the previous order, so the pinned row
  // is right on the very render that changes the list.
  const [focus, setFocus] = useState<Focus>(() => ({
    id: openingFocus(href, listKey, items, ids),
    order: ids,
  }));
  if (focus.order !== ids) {
    setFocus({
      id: movedRow(focus.id, ids, focus.order) ?? resolveFocus(focus.order, ids, focus.id),
      order: ids,
    });
  }
  const focusedId = focus.id;
  useEffect(() => {
    const item = items.find((entry) => entry.id === focusedId);
    if (item?.kind === 'row') {
      focusMemory.remember(`issue:${href}`, {
        focusedId: item.row.issueId,
        order: [],
        scrollTop: 0,
      });
    }
  }, [items, focusedId, href]);
  // The focus treatment shows only after the first key press (design-system §4, audit row 13).
  const [modality, setModality] = useState<InputModality>(INITIAL_MODALITY);
  useEffect(() => {
    // Only list keys count: Mod+K, C or typing in the command menu must not ring a row behind it.
    const onKey = (event: KeyboardEvent) => {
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
      if (shows) setModality(modalityAfter('key'));
    };
    const onPointer = () => {
      setModality(modalityAfter('pointer'));
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onPointer, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onPointer, true);
    };
  }, []);
  const showFocus = focusIsVisible(modality);
  const focusedIndex = focusedId === null ? -1 : ids.indexOf(focusedId);
  const focusedIndexRef = useRef(focusedIndex);
  useEffect(() => {
    focusedIndexRef.current = focusedIndex;
  });
  const [initialScrollTop] = useState(() => focusMemory.recall(listKey)?.scrollTop ?? 0);

  // Announce when the focused issue left the list (E2). Collapsing a group isn't a removal: the
  // check is against every issue the groups hold.
  const known = useRef(new Map<string, { issueId: string; identifier: string }>());
  // The focus before this commit: updated by the effect below, after the check reads it.
  const focusedRef = useRef(focusedId);
  useEffect(() => {
    // By focus id: the issue id on the M1 list, the row key of one copy on a grouped view.
    const now = new Map(
      allGroups(groups).flatMap((group) =>
        group.rows.map((row, index) => [group.rowKeys?.[index] ?? row.issueId, row] as const),
      ),
    );
    const issues = new Set([...now.values()].map((row) => row.issueId));
    const focused = focusedRef.current;
    const gone = focused === null ? undefined : known.current.get(focused);
    // A copy that left while another copy stays is a move, not a removal.
    if (focused !== null && gone !== undefined && !issues.has(gone.issueId)) {
      announce(`${gone.identifier} was removed`);
    }
    known.current = new Map(
      [...now].map(([id, row]) => [id, { issueId: row.issueId, identifier: row.identifier }]),
    );
  }, [groups]);
  useEffect(() => {
    focusedRef.current = focusedId;
  });

  // Remember focus and scroll for the route (§3.3 item 8).
  useEffect(() => {
    if (focusedId !== null) {
      focusMemory.remember(listKey, { focusedId, order: ids, scrollTop: scrollTop.current });
    }
  }, [focusedId, ids, listKey]);
  useEffect(
    () => () => {
      const remembered = focusMemory.recall(listKey);
      if (remembered !== undefined) {
        focusMemory.remember(listKey, { ...remembered, scrollTop: scrollTop.current });
      }
    },
    [listKey],
  );

  // What the list showed on its first render: the effect below runs once, on mount.
  const arrival = useRef({ ids, focusedId, returning });
  // On arrival (a link, `G E`, a return from the issue page) the list takes focus, on the
  // remembered row or the first one, so the `list` scope is active and `J`/`K` work at once
  // (§3.3 item 8). Not while the user is typing in a field.
  useEffect(() => {
    const active = document.activeElement;
    const typing =
      active instanceof HTMLElement &&
      (active.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName));
    if (typing) return;
    const { ids: order, focusedId: remembered, returning: back } = arrival.current;
    if (!back) hasFocus.current = true;
    const first = order[0];
    if (remembered === null && first !== undefined) setFocus({ id: first, order });
  }, []);

  // Keep DOM focus on the focused row while the user is in the list: the virtual list reuses
  // elements by index, so after a re-sort the focused element would show another issue.
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focusedIndex < 0 || !hasFocus.current) return;
    listRef.current?.scrollToIndex(focusedIndex);
    const element = grid.current?.querySelector<HTMLElement>(
      `[role="row"][aria-rowindex="${String(focusedIndex + 1)}"]`,
    );
    if (element !== null && element !== undefined && element !== document.activeElement) {
      element.focus({ preventScroll: true });
    }
  }, [focusedIndex, ids]);

  const persist = useCallback(
    (next: CollapseState) => {
      setCollapse(next);
      writeCollapse(browserStorage(), listKey, next);
    },
    [listKey],
  );
  const toggleGroup = useCallback(
    (group: ListGroup) => {
      persist({ ...collapse, [group.key]: !isCollapsed(collapse, group) });
    },
    [collapse, persist],
  );

  const rowsOf = (list: readonly ListGroup[]): SelectableRow[] =>
    allGroups(list).flatMap((group) =>
      group.rows.map((row, index) => ({
        rowKey: group.rowKeys?.[index] ?? row.issueId,
        issueId: row.issueId,
      })),
    );
  const allRows = useMemo(() => rowsOf(groups), [groups]);
  const [selection, setSelection] = useState<{
    value: Selection;
    rows: typeof allRows;
    /** How many ids the last re-read of the view dropped; said once by the effect below. */
    left: number;
  }>(() => ({ value: takeSelection(listKey), rows: allRows, left: 0 }));
  if (selection.rows !== allRows) {
    const kept = retain(selection.value, allRows);
    setSelection({
      value: kept,
      rows: allRows,
      left: selection.value.ids.length - kept.ids.length,
    });
  }
  useEffect(() => {
    // One polite announcement per batch of issues that left the view (SPEC-022 §3.1 item 9).
    if (selection.left > 0) {
      announce(
        selection.left === 1
          ? '1 issue left the selection'
          : `${String(selection.left)} issues left the selection`,
      );
    }
  }, [selection]);
  const selected = selection.value;
  const selectedIds = useMemo(() => new Set(selected.ids), [selected]);
  const open = useCallback(
    (row: ListRow, editTitle = false) => {
      keepSelection(listKey, selected);
      const source: IssueListSource = {
        href,
        routeKey: listKey,
        issueIds: orderedIssueIds(groups),
      };
      void navigate({
        href: row.pending ? `/issue/${row.issueId}` : issuePath(row.identifier, row.title),
        state: (previous) => ({
          ...previous,
          [LIST_SOURCE_STATE_KEY]: source,
          // `Shift+R` opens the page with the title in edit mode (SPEC-012 §3.6).
          ...(editTitle ? { [EDIT_TITLE_STATE_KEY]: true } : {}),
        }),
      });
    },
    [groups, href, listKey, navigate, selected],
  );

  const move = (delta: 1 | -1) => {
    if (ids.length === 0) return;
    const next = focusedIndex < 0 ? 0 : Math.min(ids.length - 1, Math.max(0, focusedIndex + delta));
    hasFocus.current = true;
    setFocus({ id: ids[next] ?? null, order: ids });
  };

  const focusedItem: ListItem | undefined = items[focusedIndex];

  // ---- Selection (SPEC-022 §3.1; PLAN-022 S13). Not on the archive page yet. ----
  const visibleRows = useMemo(
    () =>
      items.flatMap((item) =>
        item.kind === 'row' ? [{ rowKey: item.id, issueId: item.row.issueId }] : [],
      ),
    [items],
  );
  const select = (next: Selection) => {
    setSelection({ value: next, rows: allRows, left: 0 });
    if (next.ids.length === 0) announce('Selection cleared');
    else
      announce(
        next.ids.length === 1 ? '1 issue selected' : `${String(next.ids.length)} issues selected`,
      );
  };
  useEffect(() => {
    // Taken on mount: any other way back into this list starts with no selection.
    dropKeptSelection(listKey);
  }, [listKey]);
  const focusedSelectable =
    focusedItem?.kind === 'row'
      ? { rowKey: focusedItem.id, issueId: focusedItem.row.issueId }
      : undefined;
  const selectable = !flat;
  useCommand(
    'list:select',
    () => {
      if (focusedSelectable !== undefined) select(toggle(selected, allRows, focusedSelectable));
    },
    { when: () => selectable },
  );
  useCommand(
    'list:select-range',
    () => {
      if (focusedSelectable === undefined) return;
      const { rowKey } = focusedSelectable;
      select(extendTo(selected, allRows, visibleRows, rowKey, rowKey));
    },
    { when: () => selectable },
  );
  const extendBy = (delta: 1 | -1) => {
    // Headers are skipped: the next issue row in that direction takes focus.
    let index = focusedIndex + delta;
    while (items[index]?.kind === 'header') index += delta;
    const target = items[index];
    if (target?.kind !== 'row') return;
    hasFocus.current = true;
    setFocus({ id: target.id, order: ids });
    select(
      extendTo(selected, allRows, visibleRows, target.id, focusedSelectable?.rowKey ?? target.id),
    );
  };
  useCommand(
    'list:select-next',
    () => {
      extendBy(1);
    },
    { when: () => selectable },
  );
  useCommand(
    'list:select-previous',
    () => {
      extendBy(-1);
    },
    { when: () => selectable },
  );
  useCommand(
    'list:select-all',
    () => {
      select(selectAll(selected, allRows));
    },
    { when: () => selectable },
  );
  useCommand(
    'list:select-group',
    () => {
      if (focusedItem === undefined) return;
      const group =
        focusedItem.kind === 'header'
          ? focusedItem.group
          : allGroups(groups).find((g) =>
              g.rows.some((r, index) => (g.rowKeys?.[index] ?? r.issueId) === focusedItem.id),
            );
      if (group !== undefined) select(selectGroup(selected, allRows, rowsOf([group])));
    },
    { when: () => selectable },
  );
  useCommand(
    'ui:escape',
    () => {
      select(clearSelection());
    },
    { when: () => selected.ids.length > 0 },
  );

  // The issue commands (SPEC-012 §3.6, PLAN-012 S6) act on the focused row.
  const subjectOf = (row: ListRow): IssueSubject => {
    const facts =
      app.readyStore === null ? undefined : readIssueFacts(app.readyStore.pool, row.issueId);
    return {
      id: row.issueId,
      identifier: row.pending ? null : row.identifier,
      title: row.title,
      teamKey: row.identifier.slice(0, row.identifier.lastIndexOf('-')),
      lifecycle: facts?.lifecycle ?? archive?.subjectOf(row.issueId)?.lifecycle ?? 'live',
      // A row the replica doesn't hold (the archive pages read the server) can't be edited here.
      editable: facts?.lifecycle === 'live',
    };
  };
  const focusedRow = focusedItem?.kind === 'row' ? focusedItem.row : undefined;
  const rowElement = (issueId: string): Element | null => {
    // The focused copy when the issue has several rows, else its first row.
    const focusedCopy =
      focusedItem?.kind === 'row' && focusedItem.row.issueId === issueId ? focusedIndex : -1;
    const index =
      focusedCopy >= 0
        ? focusedCopy
        : items.findIndex((item) => item.kind === 'row' && item.row.issueId === issueId);
    return index < 0
      ? null
      : (grid.current?.querySelector(`[role="row"][aria-rowindex="${String(index + 1)}"]`) ?? null);
  };
  /** After a picker or the delete dialog: focus goes back to the focused row (SPEC-012 §3.5). */
  const refocusRow = useCallback(() => {
    hasFocus.current = true;
    // After Radix has restored focus itself (it does so in a timeout of its own).
    window.setTimeout(() => {
      const element = grid.current?.querySelector<HTMLElement>(
        `[role="row"][aria-rowindex="${String(focusedIndexRef.current + 1)}"]`,
      );
      element?.focus({ preventScroll: true });
    }, 0);
  }, []);
  useIssueCommands(() => (focusedRow === undefined ? undefined : subjectOf(focusedRow)), {
    anchor: () => (focusedRow === undefined ? null : rowElement(focusedRow.issueId)),
    onOverlayClosed: refocusRow,
    rename: () => {
      if (focusedRow !== undefined) open(focusedRow, true);
    },
    selection: () => selected.ids,
  });
  useCommand('list:next', () => {
    move(1);
  });
  useCommand('list:previous', () => {
    move(-1);
  });
  useCommand('list:open', () => {
    // Enter on a group header is deliberately unbound (`T` toggles it, design-system §5.3).
    if (focusedItem?.kind === 'row') open(focusedItem.row);
  });
  useCommand('list:toggle-group', () => {
    if (focusedItem?.kind === 'header') toggleGroup(focusedItem.group);
  });
  useCommand('list:toggle-all-groups', () => {
    const every = allGroups(groups);
    const anyOpen = every.some((group) => !isCollapsed(collapse, group));
    persist({ ...collapse, ...Object.fromEntries(every.map((group) => [group.key, anyOpen])) });
    // Rows may vanish under focus: the header of the focused row's group takes it (collapsed).
    if (anyOpen && focusedItem?.kind === 'row') {
      // The top-level header: with everything collapsed, sub-group headers are hidden too.
      const group = groups.find((g) =>
        allGroups([g]).some((inner) =>
          inner.rows.some((r, index) => (inner.rowKeys?.[index] ?? r.issueId) === focusedItem.id),
        ),
      );
      if (group !== undefined) setFocus({ id: `group:${group.key}`, order: focus.order });
    }
  });

  // ---- Moving rows (SPEC-020 §3.6, §3.7; SPEC-022 §3.4). ----
  /** The group a list item belongs to: its column, and its lane when sub-grouped. */
  const cellAt = (index: number): { cell: BoardCell; rows: string[]; name: string } | null => {
    let at = index;
    while (at >= 0 && items[at]?.kind !== 'header') at -= 1;
    const header = items[at];
    if (header?.kind !== 'header') return null;
    const leaf = header.group;
    const top = header.level === 2 ? groups.find((g) => g.subGroups?.includes(leaf)) : leaf;
    // A header that only holds sub-groups takes no drop of its own.
    if (top?.dropKey === undefined || leaf.dropKey === undefined || leaf.subGroups !== undefined) {
      return null;
    }
    return {
      cell: { columnKey: top.dropKey, laneKey: header.level === 2 ? leaf.dropKey : null },
      rows: leaf.rows.map((row) => row.issueId),
      name: leaf.name,
    };
  };
  const moveItem = (index: number): MoveItem | undefined => {
    const item = items[index];
    const found = cellAt(index);
    return item?.kind !== 'row' || found === null
      ? undefined
      : { id: item.row.issueId, identifier: item.row.identifier, from: found.cell };
  };
  // From the groups, not from the lines shown: collapsed groups hold selected issues too.
  function* itemCells() {
    for (const top of groups) {
      for (const leaf of top.subGroups ?? [top]) {
        if (top.dropKey === undefined || leaf.dropKey === undefined) continue;
        yield {
          cell: { columnKey: top.dropKey, laneKey: leaf === top ? null : leaf.dropKey },
          rows: leaf.rows.map((row) => ({ id: row.issueId, identifier: row.identifier })),
        };
      }
    }
  }
  /** `lead` is the grabbed or focused line: under Label grouping that copy is the one that moves. */
  const selectedItems = (lead = focusedIndex): MoveItem[] =>
    selected.ids.length === 0 ? [] : selectionItems(itemCells(), selectedIds, moveItem(lead));
  const cells: MoveCells = {
    columns: groups.flatMap((g) =>
      g.dropKey === undefined ? [] : [{ key: g.dropKey, name: g.name }],
    ),
    rows: (cell) => {
      const top = groups.find((g) => g.dropKey === cell.columnKey);
      const leaf =
        cell.laneKey === null ? top : top?.subGroups?.find((g) => g.dropKey === cell.laneKey);
      return leaf?.rows.map((row) => row.issueId) ?? [];
    },
  };
  const send = (request: Parameters<typeof runMove>[1]) => {
    const ready = app.readyStore;
    if (moving === undefined || ready === null) return;
    hasFocus.current = true;
    runMove({ ready, store, scope: moving.scope, state: moving.viewState }, request);
  };
  useMoveCommands({
    enabled: moving !== undefined,
    manual,
    focused: () => (focusedItem?.kind === 'row' ? moveItem(focusedIndex) : undefined),
    selected: () => selectedItems(),
    selectionSize: selected.ids.length,
    cells: () => cells,
    run: send,
  });

  interface ListHit extends DropHit {
    /** Where the drop line (manual) or the target group's tint is drawn. */
    readonly mark: { top: number; left: number; width: number; height: number };
  }
  const hitAt = (x: number, y: number): ListHit | null => {
    const under = document.elementFromPoint(x, y)?.closest<HTMLElement>('[role="row"]');
    if (under === null || under === undefined || !grid.current?.contains(under)) return null;
    const index = Number(under.getAttribute('aria-rowindex')) - 1;
    const found = cellAt(index);
    if (found === null) return null;
    const box = under.getBoundingClientRect();
    const item = items[index];
    let line: number | null = null;
    let top = box.top;
    if (manual) {
      if (item?.kind === 'row') {
        const below = y > box.top + box.height / 2;
        line = found.rows.indexOf(item.row.issueId) + (below ? 1 : 0);
        top = below ? box.bottom : box.top;
      } else {
        line = 0;
        top = box.bottom;
      }
    }
    return {
      to: found.cell,
      rows: found.rows,
      line,
      destination: found.name,
      mark: { top, left: box.left, width: box.width, height: line === null ? box.height : 0 },
    };
  };
  const drag = useIssueDrag<ListHit>({
    hitAt,
    itemsFor: (subject) => {
      // The grabbed row, or where the issue is now if the grabbed one has gone.
      let at = items.findIndex((item) => item.id === subject.rowKey);
      if (at < 0) {
        at = items.findIndex((item) => item.kind === 'row' && item.row.issueId === subject.issueId);
      }
      if (selectedIds.has(subject.issueId)) {
        return tooMany(selected.ids.length) ? [] : selectedItems(at);
      }
      const found = moveItem(at);
      return found === undefined ? [] : [found];
    },
    onDrop: (moved, hit, subject) => {
      if (moved.length === 0) {
        if (!tooMany(selected.ids.length)) {
          say(`${subject.identifier} is no longer here. Nothing was moved.`);
        }
        return;
      }
      send({ ...hit, items: moved });
    },
    scroller: () => grid.current?.querySelector('[role="treegrid"]')?.parentElement ?? null,
  });
  const selectedCount = (group: ListGroup): number =>
    selectedIds.size === 0
      ? 0
      : new Set(
          allGroups([group])
            .flatMap((g) => g.rows.map((row) => row.issueId))
            .filter((id) => selectedIds.has(id)),
        ).size;

  const itemHeight = useCallback(
    (index: number) => {
      const item = items[index];
      if (item?.kind === 'header') return GROUP_HEADER_HEIGHT;
      return compact ? ROW_HEIGHT_COMPACT : ROW_HEIGHT;
    },
    [items, compact],
  );
  const isHeader = useCallback((index: number) => items[index]?.kind === 'header', [items]);

  const displayName = (): string => {
    const store = app.readyStore;
    const userId = app.session?.userId;
    if (store === null || userId === undefined) return '';
    return store.pool.get(User, userId)?.displayName ?? '';
  };

  /** The key hint of a command, only once the build binds it (a hint never names a dead key). */
  const keyHint = (command: CommandId): { shortcut: string | readonly string[] } | undefined => {
    const keys = shortcutsFor(command)[0];
    return keys === undefined ? undefined : { shortcut: keys };
  };

  const restoreFromRow = (server: LifecycleSubject) => {
    const store = app.readyStore;
    if (store === null || server.identifier === null) return;
    if (store.connection !== 'online') {
      // §3.3 item 7: the archive page's restore never queues.
      toast({ message: RESTORE_NEEDS_NETWORK });
      return;
    }
    const identifier = server.identifier;
    return restoreIssue(
      store,
      { id: server.id, identifier },
      {
        open: () => {
          void navigate({ href: issuePath(identifier, '') });
        },
      },
    );
  };

  const rowMenu = (row: ListRow): MenuEntry[] => {
    const subject = subjectOf(row);
    const copy: MenuEntry = {
      type: 'submenu',
      label: 'Copy',
      icon: <Copy aria-hidden="true" />,
      items: COPY_ITEMS.map((item) => ({
        type: 'item',
        label: item.label,
        onSelect: () => {
          void runCopy(
            planCopy(item.kind, subject, window.location.origin, displayName()),
            typeof navigator === 'undefined' ? undefined : navigator.clipboard,
          );
        },
      })),
    };
    // SPEC-015 §3.3 item 2: an archive row has Copy › and Restore (`#`), nothing else.
    const server = archive?.subjectOf(row.issueId);
    if (server !== undefined) {
      const restoreKeys = keyHint('issue:restore');
      return restorable(server)
        ? [
            copy,
            { type: 'separator' },
            {
              type: 'item',
              label: 'Restore',
              icon: <ArchiveRestore aria-hidden="true" />,
              ...restoreKeys,
              onSelect: () => {
                void restoreFromRow(server);
              },
            },
          ]
        : [copy];
    }
    // An issue the replica doesn't hold, or an archived or deleted one, only copies (§3.8).
    if (!subject.editable) return [copy];
    const picker = (
      label: string,
      kind: PickerKind,
      command: CommandId,
      icon: ReactNode,
    ): MenuEntry => ({
      type: 'item',
      label,
      icon,
      ...keyHint(command),
      // After the menu has closed, so its focus return doesn't take focus from the picker.
      onSelect: () => {
        window.setTimeout(() => {
          openPicker({
            kind,
            issueId: row.issueId,
            anchor: rowElement(row.issueId),
            onClosed: refocusRow,
          });
        }, 0);
      },
    });
    return [
      picker('Status', 'status', 'issue:status', <CircleDot aria-hidden="true" />),
      picker('Priority', 'priority', 'issue:priority', <SignalHigh aria-hidden="true" />),
      picker('Assignee', 'assignee', 'issue:assignee', <UserIcon aria-hidden="true" />),
      picker('Labels', 'labels', 'issue:labels', <Tag aria-hidden="true" />),
      // Hidden while the team doesn't use estimates: the row has no estimate cell either.
      ...(row.estimate === undefined
        ? []
        : [picker('Estimate', 'estimate', 'issue:estimate', <Gauge aria-hidden="true" />)]),
      picker('Due date', 'dueDate', 'issue:due-date', <Calendar aria-hidden="true" />),
      { type: 'separator' },
      copy,
      ...(subject.identifier === null
        ? []
        : ([
            { type: 'separator' },
            {
              type: 'item',
              label: 'Delete',
              icon: <Trash2 aria-hidden="true" />,
              ...keyHint('issue:delete'),
              onSelect: () => {
                askDelete({
                  issueId: row.issueId,
                  identifier: subject.identifier ?? '',
                  title: row.title,
                  onClosed: refocusRow,
                });
              },
            },
          ] satisfies MenuEntry[])),
    ];
  };

  // The `+` shows once PLAN-012 S5's composer registers `issue:create` (no dead button before).
  const addAvailable = useObserved(
    useCallback(() => commands.isAvailable('issue:create'), [commands]),
  );

  const renderItem = ({ index, style, tabIndex }: VirtualItemProps) => {
    const item = items[index];
    if (item === undefined) return null;
    const focused = item.id === focusedId;
    if (item.kind === 'header') {
      const { group } = item;
      return (
        <GroupHeader
          key={item.id}
          name={group.name}
          count={group.count ?? group.rows.length}
          {...(groupCount === undefined
            ? {}
            : {
                countMode: groupCount.mode,
                onToggleCountMode: groupCount.toggle,
                ...(group.estimateSum === undefined
                  ? {}
                  : { estimateLabel: `${String(group.estimateSum)} pts` }),
              })}
          selectedCount={selectedCount(group)}
          {...(item.level === undefined ? {} : { level: item.level })}
          icon={
            group.plain === true ? null : (
              <StatusIcon category={group.category} color={group.color} />
            )
          }
          collapsed={isCollapsed(collapse, group)}
          onToggle={() => {
            setFocus({ id: item.id, order: ids });
            toggleGroup(group);
          }}
          {...(addAvailable && group.noAdd !== true
            ? {
                onAdd: () => {
                  // The composer opens with the group's status (and the user, on Assigned).
                  openComposerWith({ kind: 'group', add: group.add }, (id) => commands.run(id));
                },
              }
            : {})}
          rowIndex={index + 1}
          tabIndex={tabIndex}
          focused={focused}
          showFocus={showFocus}
          style={style}
        />
      );
    }
    const { row } = item;
    return (
      <ContextMenu key={item.id} items={rowMenu(row)}>
        <div
          role="none"
          style={style}
          data-shortcut-scope="issue"
          className={styles.rowFrame}
          data-dragging={drag.dragging?.ids.has(row.issueId) === true || undefined}
          data-selecting={selected.ids.length > 0 || undefined}
          onPointerDown={(event) => {
            // A row no drop could move doesn't start a drag.
            if (moving === undefined || row.pending || moveItem(index) === undefined) return;
            drag.start(event, {
              rowKey: item.id,
              issueId: row.issueId,
              identifier: row.identifier,
              title: row.title,
            });
          }}
          onPointerEnter={(event) => {
            pointerPlace.track(event);
            hover.enter(row.issueId);
          }}
          onPointerMove={pointerPlace.track}
          onPointerLeave={() => {
            pointerPlace.leave();
            hover.leave();
          }}
          onClickCapture={(event) => {
            if (drag.swallowClick()) {
              event.preventDefault();
              event.stopPropagation();
              return;
            }
            if (!selectable) return;
            // The gutter checkbox selects by itself.
            if (event.target instanceof Element && event.target.closest(`.${styles.check ?? ''}`)) {
              return;
            }
            if (event.shiftKey) {
              // Shift-click selects from the anchor to this row and doesn't open it.
              event.preventDefault();
              event.stopPropagation();
              setFocus({ id: item.id, order: ids });
              select(extendTo(selected, allRows, visibleRows, item.id, item.id));
            } else if ((event.metaKey || event.ctrlKey) && !row.pending) {
              // D6, E31: a new tab; selection and focus stay as they are.
              event.preventDefault();
              event.stopPropagation();
              window.open(issuePath(row.identifier, row.title), '_blank', 'noopener');
            }
          }}
        >
          {selectable && (
            <span
              aria-hidden="true"
              className={styles.check}
              data-checked={selectedIds.has(row.issueId) || undefined}
            >
              <Checkbox
                aria-label={`Select ${row.identifier}`}
                tabIndex={-1}
                checked={selectedIds.has(row.issueId)}
                onCheckedChange={() => {
                  select(toggle(selected, allRows, { rowKey: item.id, issueId: row.issueId }));
                }}
              />
            </span>
          )}
          <IssueRow
            rowIndex={index + 1}
            identifier={row.identifier}
            title={row.title}
            priority={row.priority}
            status={row.status}
            labels={row.labels}
            {...(row.estimate === undefined ? {} : { estimate: row.estimate })}
            dueDate={row.dueDate}
            project={row.project ?? null}
            cycle={row.cycle ?? null}
            milestone={row.milestone ?? null}
            {...(row.blocked === undefined ? {} : { blocked: row.blocked })}
            {...(row.subIssues === undefined ? {} : { subIssues: row.subIssues })}
            assignee={row.assignee}
            createdLabel={row.createdLabel}
            {...(row.updated === undefined
              ? {}
              : { updatedLabel: row.updated.label, updatedTitle: row.updated.title })}
            compact={compact}
            {...(columns === undefined ? {} : { columns })}
            pending={row.pending}
            focused={focused}
            {...(selectable ? { selected: selectedIds.has(row.issueId) } : {})}
            showFocus={showFocus}
            tabIndex={tabIndex}
            style={{ height: '100%' }}
            onOpen={() => {
              open(row);
            }}
            // The pills open their pickers (§3.3 item 5), on an issue the user can edit.
            {...(subjectOf(row).editable
              ? {
                  onPropertyClick: (property: PickerKind, anchor: HTMLElement) => {
                    openPicker({
                      kind: property,
                      issueId: row.issueId,
                      anchor,
                      onClosed: refocusRow,
                    });
                  },
                }
              : {})}
          />
        </div>
      </ContextMenu>
    );
  };

  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    hasFocus.current = true;
    const rowIndex = event.target.closest('[role="row"]')?.getAttribute('aria-rowindex');
    const id = rowIndex === null || rowIndex === undefined ? undefined : ids[Number(rowIndex) - 1];
    if (id !== undefined && id !== focusedId) setFocus({ id, order: ids });
  };
  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget;
    // Focus moving into a picker, the delete dialog or a menu keeps the list "focused": it takes
    // focus back when that closes (SPEC-012 §3.5), and a removed row's neighbour gets it (E2).
    const intoOverlay =
      next instanceof Element &&
      next.closest('[role="dialog"], [role="alertdialog"], [role="menu"]') !== null;
    if (!event.currentTarget.contains(next) && !intoOverlay) hasFocus.current = false;
  };

  return (
    // The `list` scope is read from the focused element's ancestors (shortcuts §2).
    <div
      ref={grid}
      className={styles.list}
      data-shortcut-scope="list"
      onFocus={onFocus}
      onBlur={onBlur}
    >
      {selected.ids.length > 0 && <SelectionTarget ids={selected.ids} />}
      {archive !== undefined && (
        <ArchiveRowCommands
          subject={() =>
            focusedRow === undefined ? undefined : archive.subjectOf(focusedRow.issueId)
          }
          onOverlayClosed={refocusRow}
        />
      )}
      {archive === undefined && (
        <PeekHost
          focusHovered={() => {
            const under = pointerPlace.under('[role="row"]');
            if (under === null || grid.current?.contains(under) !== true) return false;
            const item = items[Number(under.getAttribute('aria-rowindex')) - 1];
            if (item?.kind !== 'row' || item.id === focusedId) return false;
            hasFocus.current = true;
            setFocus({ id: item.id, order: ids });
            return true;
          }}
          onOpenPage={() => {
            if (focusedRow !== undefined) open(focusedRow);
          }}
          subject={
            focusedRow === undefined
              ? undefined
              : {
                  issueId: focusedRow.issueId,
                  identifier: focusedRow.identifier,
                  title: focusedRow.title,
                  row: focusedRow,
                }
          }
        />
      )}
      {archive === undefined && focusedRow !== undefined && (
        <IssueFavoriteCommand issueId={focusedRow.issueId} />
      )}
      {focusedRow !== undefined && (
        <RowTarget id={focusedRow.issueId} label={focusedRow.identifier} />
      )}
      <VirtualList
        ref={listRef}
        aria-label={ariaLabel}
        multiselectable={selectable}
        count={items.length}
        itemHeight={itemHeight}
        isHeader={isHeader}
        renderItem={renderItem}
        pinnedIndex={focusedIndex < 0 ? null : focusedIndex}
        initialScrollTop={initialScrollTop}
        onScrollTopChange={(top) => {
          scrollTop.current = top;
        }}
        onRangeChange={onRangeChange}
      />
      {drag.dragging !== null && <DragPreview dragging={drag.dragging} />}
      {drag.over !== null && (
        <div
          aria-hidden="true"
          className={drag.over.line === null ? styles.dropGroup : styles.dropLine}
          style={drag.over.mark}
        />
      )}
      {selected.ids.length > 0 && archive === undefined && (
        <div className={styles.bar}>
          <BulkBar
            issueIds={selected.ids}
            onClear={() => {
              select(clearSelection());
            }}
            onOverlayClosed={refocusRow}
          />
        </div>
      )}
    </div>
  );
}
