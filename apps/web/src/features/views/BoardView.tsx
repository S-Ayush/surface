// A view in board layout (SPEC-020 §3.2; PLAN-020 S18): the grid of `@surface/ui` fed from the
// replica. Cards sit in the `list` shortcut scope, so J, K, Enter and the issue keys work as on
// the list; `←` and `→` move between columns. Dragging is S20.
import type { ReadonlyPool } from '@surface/sync-client';
import { WorkflowStatus } from '@surface/domain/model';
import { groupingKeyOf, isPriority, issuePath, type ViewState } from '@surface/domain';
import {
  BoardCard,
  BoardColumnHeader,
  BoardEmptyColumn,
  Button,
  Checkbox,
  EmptyState,
  Avatar,
  HiddenColumns,
  IconButton,
  PriorityIcon,
  StatusIcon,
  SwimlaneHeader,
  VirtualGrid,
  boardCardChips,
  cardHeight,
  type BoardCardProps,
  type GridLaneInput,
  type VirtualCardProps,
  type VirtualGridHandle,
} from '@surface/ui';
import { useNavigate } from '@tanstack/react-router';
import { EyeOff, Plus } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type FocusEvent } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { useSyncStore } from '@surface/sync-react';
import { announce } from '../issues/announcer.js';
import { BulkBar } from '../issues/BulkBar.js';
import { browserStorage, readCollapse, writeCollapse } from '../issues/collapse-state.js';
import { PeekHost, usePointerPlace } from '../issues/Peek.js';
import {
  clear as clearSelection,
  extendTo,
  retain,
  selectAll,
  selectGroup,
  toggle,
  type SelectableRow,
  type Selection,
} from '../issues/selection.js';
import { useCommandContext } from '../../command-menu/context.js';
import { useCommand, useCommandRegistry } from '../../shortcuts/ShortcutProvider.js';
import type { FilterPasses } from '../filters/filter-eval.js';
import { openComposerWith } from '../issues/composer-request.js';
import {
  EDIT_TITLE_STATE_KEY,
  LIST_SOURCE_STATE_KEY,
  focusMemory,
  type IssueListSource,
} from '../issues/focus-model.js';
import { readIssueFacts } from '../issues/issue-pickers.js';
import type { AddTarget, ListScope } from '../issues/list-model.js';
import { groupActions } from '../context-menu/group-menu.js';
import { issueMenuProps, useIssueMenuSource } from '../context-menu/issue-menu.js';
import { RowTarget, setRowTarget } from '../context-menu/row-commands.js';
import { IssueFavoriteCommand } from '../favorites/FavoriteButton.js';
import styles from '../issues/IssueList.module.css';
import { useIssueCommands } from '../issues/useIssueCommands.js';
import type { IssueSubject } from '../issues/subjects.js';
import {
  findCard,
  firstCard,
  moveHorizontal,
  moveVertical,
  resolveBoardFocus,
  type FocusLane,
} from './board-focus-model.js';
import { DragPreview } from './DragPreview.js';
import type { BoardCell } from './drop-resolve.js';
import {
  isManual,
  runMove,
  say,
  selectionItems,
  setTopMoves,
  tooMany,
  topBlock,
  topPosition,
  type TopContext,
  useColumnMoveCommands,
  useMoveCommands,
  type MoveCells,
  type MoveItem,
  type MoveRequest,
} from './move-commands.js';
import { useIssueDrag, type DropHit } from './useBoardDrag.js';
import { useBoardRows, type BoardCardRow, type BoardRows } from './useBoardRows.js';

export interface BoardViewProps {
  readonly scope: ListScope;
  /** Names the board: "Active board". */
  readonly ariaLabel: string;
  /** Focus memory lives under this key: the view. */
  readonly viewKey: string;
  /** The view's own address: where `Esc` on the issue page comes back to. */
  readonly href: string;
  readonly viewState: ViewState;
  readonly setViewState: (next: ViewState) => void;
  /** Adds rows the replica lacks (the Subscribed tab's). */
  readonly source?: (pool: ReadonlyPool) => ReadonlyPool;
  readonly passes?: FilterPasses | undefined;
}

function CardTarget({ id, label }: { id: string; label: string }) {
  useCommandContext({ kind: 'issue', ids: [id], label }, 'focus');
  return null;
}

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

/** The display property a grouping already says, so its cards don't repeat it. */
const groupedProperty = (grouping: ViewState['grouping']): string | undefined => {
  if (typeof grouping !== 'string') return undefined;
  return grouping === 'statusType' || grouping === 'label' ? undefined : grouping;
};

function cardProps(row: BoardCardRow, state: ViewState): BoardCardProps {
  const grouped = [groupedProperty(state.grouping), groupedProperty(state.subGrouping)];
  const shows = (property: ViewState['properties'][number]) =>
    state.properties.includes(property) && !grouped.includes(property);
  return {
    identifier: row.identifier,
    title: row.title,
    pending: row.pending,
    showIdentifier: shows('id'),
    assignee: shows('assignee') ? row.assignee : null,
    ...(shows('status') ? { status: row.status } : {}),
    ...(shows('priority') ? { priority: row.priority } : {}),
    ...(shows('labels') ? { labels: row.labels } : {}),
    ...(shows('estimate') && row.estimate !== undefined ? { estimate: row.estimate } : {}),
    ...(shows('dueDate') ? { dueDate: row.dueDate } : {}),
    ...(row.blocked === undefined ? {} : { blocked: row.blocked }),
    ...(shows('project') && row.project !== undefined ? { project: row.project } : {}),
    ...(shows('cycle') && row.cycle !== undefined ? { cycle: row.cycle } : {}),
    ...(shows('milestone') && row.milestone !== undefined ? { milestone: row.milestone } : {}),
    ...(shows('createdAt') ? { createdLabel: row.createdLabel } : {}),
    ...(shows('updatedAt') ? { updatedLabel: row.updatedLabel } : {}),
  };
}

const NO_LANES: readonly FocusLane[] = [];
const NO_SELECTION: Selection = { ids: [], anchor: null };
/** Where each board was scrolled to, for the way back to it (SPEC-020 §3.2). */
const scrolls = new Map<string, { top: number; left: number }>();

type GroupRefOf = BoardRows['groups'][number]['ref'];

/**
 * The new key of a card that changed column or lane: focus follows its issue (SPEC-020 §3.5).
 * Under Label grouping the copy that wasn't there before is the one that moved.
 */
function movedKey(
  key: string | null,
  lanes: readonly FocusLane[],
  before: readonly FocusLane[],
): string | null {
  if (key === null || findCard(lanes, key) !== null) return null;
  // A card key is `[lane, column, issue]`; ids hold no commas or quotes.
  const end = key.slice(key.lastIndexOf(','));
  const copies = lanes.flatMap((lane) =>
    lane.columns.flatMap((keys) => keys.filter((candidate) => candidate.endsWith(end))),
  );
  return copies.find((copy) => findCard(before, copy) === null) ?? copies[0] ?? null;
}

/** What a column's or lane's value gives a new issue; undefined when it takes none. */
function refAdd(ref: GroupRefOf): Partial<AddTarget> {
  if (ref.type === 'status' || ref.type === 'namedStatus') {
    return { statusId: ref.status.id, statusName: ref.status.name };
  }
  if (ref.type === 'priority') return { preset: { priority: ref.priority } };
  if (ref.type === 'assignee' && ref.user !== null) {
    return { preset: { assigneeId: ref.user.id } };
  }
  if (ref.type === 'label' && ref.label !== null) return { preset: { labelIds: [ref.label.id] } };
  if (ref.type === 'project' && ref.project !== null) {
    return { preset: { projectId: ref.project.id } };
  }
  if (ref.type === 'cycle' && ref.cycle !== null) return { preset: { cycleId: ref.cycle.id } };
  return {};
}

interface BoardHit extends DropHit {
  readonly lane: number;
  /** -1 over a hidden column's entry. */
  readonly column: number;
  readonly hiddenKey: string | null;
}

export function BoardView(props: BoardViewProps) {
  const { scope, viewState, viewKey, href, setViewState } = props;
  const app = useApp();
  const commands = useCommandRegistry();
  const navigate = useNavigate();
  const grid = useRef<VirtualGridHandle>(null);
  const root = useRef<HTMLDivElement>(null);
  const hasFocus = useRef(true);
  const pointerPlace = usePointerPlace();
  const data = useBoardRows(scope, props.passes, viewState, props.source);
  const board = data?.board;
  const store = useSyncStore();
  const collapseKey = `board:${viewKey}`;
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        Object.entries(readCollapse(browserStorage(), collapseKey)).flatMap(([key, shut]) =>
          shut ? [key] : [],
        ),
      ),
  );
  const [initialScroll] = useState(() => scrolls.get(viewKey));

  // A card's key holds its lane and column too: with label grouping one issue has several cards.
  const { focusLanes, rowByKey, gridLanes } = useMemo(() => {
    const byKey = new Map<string, BoardCardRow>();
    if (board === undefined) {
      return { focusLanes: NO_LANES, rowByKey: byKey, gridLanes: [] as GridLaneInput[] };
    }
    const lanes: FocusLane[] = [];
    const sized: GridLaneInput[] = [];
    for (const lane of board.lanes) {
      const isCollapsed = lane.key !== null && collapsed.has(lane.key);
      lanes.push({
        collapsed: isCollapsed,
        columns: lane.cells.map((cell, column) =>
          cell.map((issue) => {
            const key = JSON.stringify([lane.key, board.columns[column]?.key ?? '', issue.id]);
            byKey.set(key, issue.card);
            return key;
          }),
        ),
      });
      sized.push({
        key: lane.key,
        collapsed: isCollapsed,
        parts: lane.cells.map((cell) =>
          cell.map((issue) => {
            const card = cardProps(issue.card, viewState);
            return cardHeight({ title: card.title, chips: boardCardChips(card) });
          }),
        ),
      });
    }
    return { focusLanes: lanes, rowByKey: byKey, gridLanes: sized };
  }, [board, collapsed, viewState]);

  const [focus, setFocus] = useState(() => {
    // The issue focused in either layout of this page wins (SPEC-020 §3.2).
    const shared = focusMemory.recall(`issue:${href}`)?.focusedId;
    const own = focusMemory.recall(viewKey)?.focusedId ?? null;
    const key =
      own !== null && rowByKey.get(own)?.issueId === shared
        ? own
        : ([...rowByKey].find(([, row]) => row.issueId === shared)?.[0] ?? own);
    return { key, lanes: focusLanes };
  });
  if (focus.lanes !== focusLanes) {
    setFocus({
      key:
        focus.lanes === NO_LANES
          ? findCard(focusLanes, focus.key) === null
            ? firstCard(focusLanes)
            : focus.key
          : (movedKey(focus.key, focusLanes, focus.lanes) ??
            resolveBoardFocus(focus.lanes, focusLanes, focus.key)),
      lanes: focusLanes,
    });
  }
  const focusedKey = focus.key;
  const focusedAt = useMemo(() => findCard(focusLanes, focusedKey), [focusLanes, focusedKey]);
  const focusedRow = focusedKey === null ? undefined : rowByKey.get(focusedKey);
  const focusOn = (key: string | null) => {
    hasFocus.current = true;
    setFocus({ key, lanes: focusLanes });
  };

  useEffect(() => {
    if (focusedKey !== null) {
      focusMemory.remember(viewKey, { focusedId: focusedKey, order: [], scrollTop: 0 });
    }
    const issueId = focusedRow?.issueId;
    if (issueId !== undefined) {
      focusMemory.remember(`issue:${href}`, { focusedId: issueId, order: [], scrollTop: 0 });
    }
  }, [focusedKey, focusedRow, viewKey, href]);

  const cardElement = useCallback((key: string | null): HTMLElement | null => {
    if (key === null) return null;
    const wrappers = root.current?.querySelectorAll<HTMLElement>('[data-card-key]') ?? [];
    for (const wrapper of wrappers) {
      if (wrapper.dataset['cardKey'] === key) {
        return wrapper.firstElementChild instanceof HTMLElement ? wrapper.firstElementChild : null;
      }
    }
    return null;
  }, []);
  useEffect(() => {
    if (focusedAt === null || !hasFocus.current) return;
    grid.current?.scrollToCard(focusedAt);
    const active = document.activeElement;
    if (active !== null && active !== document.body && !root.current?.contains(active)) return;
    const element = cardElement(focusedKey);
    if (element !== null && element !== active) element.focus({ preventScroll: true });
  }, [focusedAt, focusedKey, cardElement]);

  // ---- Selection (SPEC-022 §3.1), as on the list. ----
  const allRows = useMemo<SelectableRow[]>(
    () => [...rowByKey].map(([rowKey, row]) => ({ rowKey, issueId: row.issueId })),
    [rowByKey],
  );
  const visibleRows = useMemo(
    () => allRows.filter((row) => findCard(focusLanes, row.rowKey) !== null),
    [allRows, focusLanes],
  );
  const [selection, setSelection] = useState({ value: NO_SELECTION, rows: allRows });
  if (selection.rows !== allRows) {
    setSelection({ value: retain(selection.value, allRows), rows: allRows });
  }
  const selected = selection.value;
  const selectedIds = useMemo(() => new Set(selected.ids), [selected]);
  const select = (next: Selection) => {
    setSelection({ value: next, rows: allRows });
    if (next.ids.length === 0) announce('Selection cleared');
    else {
      announce(
        next.ids.length === 1 ? '1 issue selected' : `${String(next.ids.length)} issues selected`,
      );
    }
  };
  const focusedSelectable =
    focusedRow === undefined || focusedKey === null
      ? undefined
      : { rowKey: focusedKey, issueId: focusedRow.issueId };
  useCommand('list:select', () => {
    if (focusedSelectable !== undefined) select(toggle(selected, allRows, focusedSelectable));
  });
  useCommand('list:select-range', () => {
    if (focusedKey !== null) {
      select(extendTo(selected, allRows, visibleRows, focusedKey, focusedKey));
    }
  });
  const extendBy = (delta: 1 | -1) => {
    const next = moveVertical(focusLanes, focusedKey, delta);
    if (next === null) return;
    focusOn(next);
    select(extendTo(selected, allRows, visibleRows, next, focusedKey ?? next));
  };
  useCommand('list:select-next', () => {
    extendBy(1);
  });
  useCommand('list:select-previous', () => {
    extendBy(-1);
  });
  useCommand('list:select-all', () => {
    select(selectAll(selected, allRows));
  });
  useCommand('list:select-group', () => {
    if (focusedAt === null) return;
    const keys = focusLanes[focusedAt.lane]?.columns[focusedAt.column] ?? [];
    select(
      selectGroup(
        selected,
        allRows,
        allRows.filter((row) => keys.includes(row.rowKey)),
      ),
    );
  });
  useCommand(
    'ui:escape',
    () => {
      select(clearSelection());
    },
    { when: () => selected.ids.length > 0 },
  );

  const open = (row: BoardCardRow, editTitle = false) => {
    const source: IssueListSource = {
      href,
      routeKey: viewKey,
      issueIds: [...new Set([...rowByKey.values()].map((card) => card.issueId))],
    };
    void navigate({
      href: row.pending ? `/issue/${row.issueId}` : issuePath(row.identifier, row.title),
      state: (previous) => ({
        ...previous,
        [LIST_SOURCE_STATE_KEY]: source,
        ...(editTitle ? { [EDIT_TITLE_STATE_KEY]: true } : {}),
      }),
    });
  };

  const cardRow = (issueId: string) => [...rowByKey.values()].find((r) => r.issueId === issueId);
  // The right-click menu of a card (SPEC-022 §3.5).
  useIssueMenuSource({
    selection: () => selected.ids,
    row: (issueId) => {
      const row = cardRow(issueId);
      return row === undefined
        ? undefined
        : { identifier: row.pending ? null : row.identifier, title: row.title };
    },
    subject: (issueId) => {
      const row = cardRow(issueId);
      return row === undefined ? undefined : subjectOf(row);
    },
    anchor: () => cardElement(focusedKey),
    refocus: () => cardElement(focusedKey)?.focus({ preventScroll: true }),
    rename: (issueId) => {
      const row = cardRow(issueId);
      if (row !== undefined) open(row, true);
    },
  });

  const subjectOf = (row: BoardCardRow): IssueSubject => {
    const facts =
      app.readyStore === null ? undefined : readIssueFacts(app.readyStore.pool, row.issueId);
    return {
      id: row.issueId,
      identifier: row.pending ? null : row.identifier,
      title: row.title,
      teamKey: row.identifier.slice(0, row.identifier.lastIndexOf('-')),
      lifecycle: facts?.lifecycle ?? 'live',
      editable: facts?.lifecycle === 'live',
    };
  };
  const subject = () => (focusedRow === undefined ? undefined : subjectOf(focusedRow));
  useIssueCommands(subject, {
    anchor: () => cardElement(focusedKey),
    onOverlayClosed: () => {
      window.setTimeout(() => {
        cardElement(focusedKey)?.focus({ preventScroll: true });
      }, 0);
    },
    rename: () => {
      if (focusedRow !== undefined) open(focusedRow, true);
    },
    selection: () => selected.ids,
  });
  useCommand('list:next', () => {
    focusOn(moveVertical(focusLanes, focusedKey, 1));
  });
  useCommand('list:previous', () => {
    focusOn(moveVertical(focusLanes, focusedKey, -1));
  });
  useCommand('board:left', () => {
    focusOn(moveHorizontal(focusLanes, focusedKey, -1));
  });
  useCommand('board:right', () => {
    focusOn(moveHorizontal(focusLanes, focusedKey, 1));
  });
  useCommand('list:open', () => {
    if (focusedRow !== undefined) open(focusedRow);
  });
  const toggleLane = (key: string) => {
    const next = new Set(collapsed);
    if (!next.delete(key)) next.add(key);
    setCollapsed(next);
    writeCollapse(
      browserStorage(),
      collapseKey,
      Object.fromEntries([...next].map((lane) => [lane, true])),
    );
  };
  useCommand(
    'list:toggle-group',
    () => {
      const key = focusedAt === null ? null : (board?.lanes[focusedAt.lane]?.key ?? null);
      if (key !== null) toggleLane(key);
    },
    { when: () => board?.lanes.some((lane) => lane.key !== null) === true },
  );

  // ---- Moving cards (SPEC-020 §3.6, §3.7; SPEC-022 §3.4). ----
  const manual = isManual(viewState);
  const cellAt = (lane: number, column: number): BoardCell | null => {
    const columnKey = board?.columns[column]?.key;
    const found = board?.lanes[lane];
    return columnKey === undefined || found === undefined
      ? null
      : { columnKey, laneKey: found.key };
  };
  const cellRows = (cell: BoardCell): string[] => {
    const group = data?.groups.find((g) => g.key === cell.columnKey);
    if (cell.laneKey === null) return group?.issues.map((issue) => issue.id) ?? [];
    const lane = group?.subGroups?.find((sub) => sub.key === cell.laneKey);
    return lane?.rows.map((row) => row.issue.id) ?? [];
  };
  const cells: MoveCells = { columns: board?.columns ?? [], rows: cellRows };
  const itemOf = (key: string): MoveItem | undefined => {
    const row = rowByKey.get(key);
    const at = findCard(focusLanes, key);
    const from = at === null ? null : cellAt(at.lane, at.column);
    return row === undefined || from === null
      ? undefined
      : { id: row.issueId, identifier: row.identifier, from };
  };
  // From the groups, not from what is shown: collapsed lanes hold selected issues too.
  function* itemCells() {
    for (const lane of board?.lanes ?? []) {
      for (const [column, cell] of lane.cells.entries()) {
        const columnKey = board?.columns[column]?.key;
        if (columnKey === undefined) continue;
        yield {
          cell: { columnKey, laneKey: lane.key },
          rows: cell.map((issue) => ({ id: issue.id, identifier: issue.card.identifier })),
        };
      }
    }
  }
  const itemIn = (key: string): MoveItem | undefined => {
    const row = rowByKey.get(key);
    if (row === undefined) return undefined;
    // A card key is `[lane, column, issue]`, collapsed lanes included.
    const [laneKey, columnKey] = JSON.parse(key) as [string | null, string, string];
    return { id: row.issueId, identifier: row.identifier, from: { columnKey, laneKey } };
  };
  const selectedItems = (leadKey: string | null = focusedKey): MoveItem[] =>
    selected.ids.length === 0
      ? []
      : selectionItems(itemCells(), selectedIds, leadKey === null ? undefined : itemIn(leadKey));
  const send = (request: MoveRequest) => {
    const ready = app.readyStore;
    if (ready === null) return;
    hasFocus.current = true;
    runMove({ ready, store, scope, state: viewState }, request);
  };
  const moves = {
    manual,
    focused: () => (focusedKey === null ? undefined : itemOf(focusedKey)),
    selected: () => selectedItems(),
    selectionSize: selected.ids.length,
    cells: () => cells,
    run: send,
  };
  useMoveCommands(moves);
  useColumnMoveCommands({
    ...moves,
    grouped: viewState.grouping !== 'none' && viewState.grouping !== 'team',
  });
  // `S` and the like on a manual board put the card at the top of its new column (D4).
  useEffect(() => {
    if (!manual) return;
    const top: TopContext = {
      grouping: viewState.grouping,
      columns: (data?.groups ?? []).map((group) => ({
        key: group.key,
        ref: group.ref,
        ids: group.issues.map((issue) => issue.id),
      })),
      statusOf: (status, issueId) => {
        const known = data?.statuses.get(status);
        if (known !== undefined || data === null) return known;
        // By name: the status of that name in the issue's own team. The rows' statuses carry no
        // team, so the replica's are asked.
        const teamId = data.groups.flatMap((g) => g.issues).find((i) => i.id === issueId)?.teamId;
        return app.readyStore?.pool
          .all(WorkflowStatus)
          .find((s) => s.teamId === teamId && s.name.toLowerCase() === status.toLowerCase());
      },
    };
    return setTopMoves({
      one: (input) => (rowByKey.size === 0 ? undefined : topPosition(input, top)),
      block: (patches) =>
        topBlock(
          patches,
          selectedItems().map((item) => item.id),
          top,
        ),
    });
  });

  const hitAt = (x: number, y: number): BoardHit | null => {
    const hidden = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-hidden-column]')
      ?.dataset['hiddenColumn'];
    if (hidden !== undefined) {
      // A hidden column changes the column only: the issue stays in its lane (§3.5 item 4).
      const cell = { columnKey: hidden, laneKey: null };
      return {
        to: cell,
        keepLane: true,
        rows: cellRows(cell),
        line: manual ? 0 : null,
        destination: board?.hidden.find((c) => c.key === hidden)?.name ?? '',
        lane: 0,
        column: -1,
        hiddenKey: hidden,
      };
    }
    const hit = grid.current?.cellAt(x, y) ?? null;
    const to = hit === null ? null : cellAt(hit.lane, hit.column);
    if (hit === null || to === null) return null;
    return {
      to,
      rows: cellRows(to),
      line: manual ? hit.line : null,
      destination: board?.columns[hit.column]?.name ?? '',
      lane: hit.lane,
      column: hit.column,
      hiddenKey: null,
    };
  };
  const drag = useIssueDrag<BoardHit>({
    hitAt,
    itemsFor: (subject) => {
      // The grabbed row, or where the issue is now if the grabbed one has gone.
      const key = rowByKey.has(subject.rowKey)
        ? subject.rowKey
        : allRows.find((row) => row.issueId === subject.issueId)?.rowKey;
      if (key === undefined) return [];
      if (!selectedIds.has(subject.issueId)) {
        const item = itemIn(key);
        return item === undefined ? [] : [item];
      }
      return tooMany(selected.ids.length) ? [] : selectedItems(key);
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
    scroller: () => grid.current?.scroller() ?? null,
  });

  const addAvailable = useObserved(
    useCallback(() => commands.isAvailable('issue:create'), [commands]),
  );

  if (data === null || board === undefined) return null;

  // Without a grouping there is one column, and nothing to hide.
  const groupingKey = viewState.grouping === 'none' ? null : groupingKeyOf(viewState.grouping);
  const setHidden = (keys: readonly string[]) => {
    if (groupingKey === null) return;
    setViewState({
      ...viewState,
      hiddenColumns: { ...viewState.hiddenColumns, [groupingKey]: [...keys] },
    });
  };
  const hiddenKeys = groupingKey === null ? [] : (viewState.hiddenColumns[groupingKey] ?? []);
  const showColumn = (key: string) => {
    setHidden(hiddenKeys.filter((hidden) => hidden !== key));
  };

  if (board.columns.length === 0 && board.hidden.length > 0) {
    return (
      <div className={styles.empty}>
        <EmptyState
          icon={<EyeOff />}
          title="All columns are hidden."
          action={
            <Button
              onClick={() => {
                setHidden([]);
              }}
            >
              Show all columns
            </Button>
          }
        />
      </div>
    );
  }

  const laneGroup = (key: string) =>
    data.groups.flatMap((g) => g.subGroups ?? []).find((g) => g.key === key);

  /** The `+` of a column, or of a column within a lane (SPEC-020 §3.5). */
  const addIn = (column: number, lane?: string): (() => void) | undefined => {
    const group = data.groups.find((g) => g.key === board.columns[column]?.key);
    if (!addAvailable || scope.kind !== 'team' || group === undefined) return undefined;
    // From any column: an empty cell has no sub-group of its own.
    const sub = lane === undefined ? undefined : laneGroup(lane);
    const add: AddTarget = {
      teamId: scope.teamId,
      statusId: '',
      statusName: '',
      assignToMe: false,
    };
    const firstOf = (category: string) =>
      app.readyStore?.pool
        .all(WorkflowStatus)
        .filter((s) => s.category === category && s.teamId === scope.teamId)
        .sort((x, y) => (x.position < y.position ? -1 : 1))[0];
    const valuesOf = (ref: GroupRefOf): Partial<AddTarget> => {
      if (ref.type !== 'statusType') return refAdd(ref);
      const status = firstOf(ref.category);
      return status === undefined ? {} : { statusId: status.id, statusName: status.name };
    };
    const own = valuesOf(group.ref);
    const other = sub === undefined ? {} : valuesOf(sub.ref);
    return () => {
      openComposerWith(
        {
          kind: 'group',
          add: { ...add, ...own, ...other, preset: { ...own.preset, ...other.preset } },
        },
        (id) => commands.run(id),
      );
    };
  };

  const laneIcon = (key: string) => {
    const ref = laneGroup(key)?.ref;
    if (ref?.type === 'status' || ref?.type === 'namedStatus') {
      const status = data.statuses.get(ref.status.id);
      return status === undefined ? null : (
        <StatusIcon category={status.category} color={status.color} />
      );
    }
    if (ref?.type === 'priority' && isPriority(ref.priority)) {
      return <PriorityIcon priority={ref.priority} />;
    }
    if (ref?.type === 'assignee' && ref.user !== null) {
      return <Avatar name={ref.user.displayName} size={20} aria-hidden="true" />;
    }
    return null;
  };

  const renderHeader = (index: number) => {
    const column = board.columns[index];
    if (column === undefined) return null;
    const { ref } = column;
    const status =
      ref.type === 'status' || ref.type === 'namedStatus'
        ? data.statuses.get(ref.status.id)
        : undefined;
    const hide =
      viewState.grouping === 'none'
        ? undefined
        : () => {
            setHidden([...hiddenKeys, column.key]);
          };
    const add = addIn(index);
    const name = viewState.grouping === 'none' ? props.ariaLabel : column.name;
    // Right-click offers what the header's buttons do (SPEC-022 §3.11).
    return (
      <RowTarget
        kind="group"
        id={`column:${column.key}`}
        label={name}
        actions={groupActions({ create: add, hide })}
      >
        {(target) => (
          <div role="none" className={styles.menuTarget} {...target}>
            <BoardColumnHeader
              name={name}
              count={viewState.groupCount === 'estimate' ? column.estimateSum : column.count}
              icon={
                status === undefined ? null : (
                  <StatusIcon category={status.category} color={status.color} />
                )
              }
              {...(hide === undefined ? {} : { onHide: hide })}
              {...(add === undefined ? {} : { onAdd: add })}
            />
          </div>
        )}
      </RowTarget>
    );
  };

  const renderCard = (card: VirtualCardProps) => {
    const key = focusLanes[card.lane]?.columns[card.column]?.[card.index];
    const row = key === undefined ? undefined : rowByKey.get(key);
    if (key === undefined || row === undefined) return null;
    return (
      <div
        key={key}
        role="presentation"
        className={styles.cardFrame}
        data-card-key={key}
        onPointerEnter={pointerPlace.track}
        onPointerMove={pointerPlace.track}
        onPointerLeave={pointerPlace.leave}
        data-shortcut-scope="issue"
        data-dragging={drag.dragging?.ids.has(row.issueId) === true || undefined}
        {...issueMenuProps(row.issueId)}
        onPointerDown={(event) => {
          if (event.button !== 0 || row.pending) return;
          focusOn(key);
          drag.start(event, {
            rowKey: key,
            issueId: row.issueId,
            identifier: row.identifier,
            title: row.title,
          });
        }}
        onContextMenu={() => {
          focusOn(key);
        }}
        onClickCapture={(event) => {
          if (drag.swallowClick()) {
            event.preventDefault();
            event.stopPropagation();
          } else if (event.shiftKey) {
            event.preventDefault();
            event.stopPropagation();
            focusOn(key);
            select(extendTo(selected, allRows, visibleRows, key, key));
          } else if (event.metaKey || event.ctrlKey) {
            event.preventDefault();
            event.stopPropagation();
            select(toggle(selected, allRows, { rowKey: key, issueId: row.issueId }));
          }
        }}
      >
        <BoardCard
          {...cardProps(row, viewState)}
          role="option"
          aria-setsize={card.setSize}
          aria-posinset={card.posInSet}
          selected={selectedIds.has(row.issueId)}
          focused={key === focusedKey}
          tabIndex={card.tabIndex}
          style={card.style}
          onOpen={() => {
            open(row);
          }}
        />
        <span
          aria-hidden="true"
          className={styles.cardCheck}
          data-checked={selectedIds.has(row.issueId) || undefined}
          style={{ top: card.style.top }}
        >
          <Checkbox
            aria-label={`Select ${row.identifier}`}
            tabIndex={-1}
            checked={selectedIds.has(row.issueId)}
            onClick={(event) => {
              event.stopPropagation();
            }}
            onCheckedChange={() => {
              select(toggle(selected, allRows, { rowKey: key, issueId: row.issueId }));
            }}
          />
        </span>
      </div>
    );
  };

  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    hasFocus.current = true;
    const key = event.target.closest<HTMLElement>('[data-card-key]')?.dataset['cardKey'];
    if (key !== undefined && key !== focusedKey) setFocus({ key, lanes: focusLanes });
  };

  return (
    <div
      ref={root}
      className={styles.list}
      data-shortcut-scope="list"
      onFocus={onFocus}
      onBlur={(event) => {
        const next = event.relatedTarget;
        const intoOverlay =
          next instanceof Element &&
          next.closest('[role="dialog"], [role="alertdialog"], [role="menu"]') !== null;
        if (!event.currentTarget.contains(next) && !intoOverlay) hasFocus.current = false;
      }}
    >
      <IssueFavoriteCommand issueId={focusedRow?.issueId} />
      {focusedRow !== undefined && (
        <CardTarget id={focusedRow.issueId} label={focusedRow.identifier} />
      )}
      {selected.ids.length > 0 && <SelectionTarget ids={selected.ids} />}
      {focusedRow !== undefined && (
        <PeekHost
          focusHovered={() => {
            const key = pointerPlace.under('[data-card-key]')?.dataset['cardKey'];
            if (key === undefined || key === focusedKey || !rowByKey.has(key)) return false;
            focusOn(key);
            return true;
          }}
          onOpenPage={() => {
            open(focusedRow);
          }}
          subject={{
            issueId: focusedRow.issueId,
            identifier: focusedRow.identifier,
            title: focusedRow.title,
            row: focusedRow,
          }}
        />
      )}
      {drag.dragging !== null && <DragPreview dragging={drag.dragging} />}
      <VirtualGrid
        ref={grid}
        className={styles.board}
        aria-label={props.ariaLabel}
        columns={board.columns.length}
        lanes={gridLanes}
        pinned={focusedAt}
        dropTarget={drag.over === null || drag.over.column < 0 ? null : drag.over}
        dropLine={
          drag.over === null || drag.over.column < 0 || drag.over.line === null
            ? null
            : { lane: drag.over.lane, column: drag.over.column, line: drag.over.line }
        }
        anchorKey={focusedKey}
        initialScroll={initialScroll}
        onScrollChange={(scroll) => {
          scrolls.set(viewKey, scroll);
        }}
        renderColumnHeader={renderHeader}
        renderLaneHeader={(index) => {
          const lane = board.lanes[index];
          if (lane === undefined || lane.key === null) return null;
          const key = lane.key;
          const toggle = () => {
            toggleLane(key);
          };
          return (
            <RowTarget
              kind="group"
              id={`lane:${key}`}
              label={lane.name}
              actions={groupActions({ collapsed: collapsed.has(key), toggle })}
            >
              {(target) => (
                <div role="none" className={styles.menuTarget} {...target}>
                  <SwimlaneHeader
                    icon={laneIcon(key)}
                    name={lane.name}
                    count={lane.count}
                    collapsed={collapsed.has(key)}
                    onToggle={toggle}
                  />
                </div>
              )}
            </RowTarget>
          );
        }}
        renderLaneCell={(index, column) => {
          const key = board.lanes[index]?.key;
          const onAdd = key === null || key === undefined ? undefined : addIn(column, key);
          return onAdd === undefined ? null : (
            <IconButton
              size="sm"
              icon={<Plus />}
              aria-label={`Create issue in ${board.columns[column]?.name ?? ''}, ${board.lanes[index]?.name ?? ''}`}
              onClick={onAdd}
            />
          );
        }}
        renderCard={renderCard}
        renderEmpty={() => <BoardEmptyColumn />}
        partLabel={(lane, column, count) => {
          const name = board.columns[column]?.name ?? '';
          const laneName = board.lanes[lane]?.name ?? '';
          const issues = `${String(count)} ${count === 1 ? 'issue' : 'issues'}`;
          return laneName === '' ? `${name}, ${issues}` : `${name}, ${laneName}, ${issues}`;
        }}
        trailing={
          <HiddenColumns
            columns={board.hidden}
            onShow={showColumn}
            dropKey={drag.over?.hiddenKey ?? null}
            itemProps={(column) =>
              setRowTarget(
                'group',
                `hidden:${column.key}`,
                column.name,
                groupActions({
                  show: () => {
                    showColumn(column.key);
                  },
                }),
              )
            }
          />
        }
      />
      {selected.ids.length > 0 && (
        <div className={styles.bar}>
          <BulkBar
            issueIds={selected.ids}
            onClear={() => {
              select(clearSelection());
            }}
            onOverlayClosed={() => {
              cardElement(focusedKey)?.focus({ preventScroll: true });
            }}
          />
        </div>
      )}
    </div>
  );
}
