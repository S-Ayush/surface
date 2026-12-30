// A view in board layout (SPEC-020 §3.2; PLAN-020 S18): the grid of `@surface/ui` fed from the
// replica. Cards sit in the `list` shortcut scope, so J, K, Enter and the issue keys work as on
// the list; `←` and `→` move between columns. Dragging is S20.
import type { ReadonlyPool } from '@surface/sync-client';
import { groupingKeyOf, issuePath, type ViewState } from '@surface/domain';
import {
  BoardCard,
  BoardColumnHeader,
  BoardEmptyColumn,
  Button,
  EmptyState,
  HiddenColumns,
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
import { EyeOff } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type FocusEvent } from 'react';
import { useApp, useObserved } from '../../app/context.js';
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
import type { ListScope } from '../issues/list-model.js';
import { groupActions } from '../context-menu/group-menu.js';
import { issueMenuProps, useIssueMenuSource } from '../context-menu/issue-menu.js';
import { RowTarget, setRowTarget } from '../context-menu/row-commands.js';
import { IssueFavoriteCommand } from '../favorites/FavoriteButton.js';
import styles from '../issues/IssueList.module.css';
import { useIssueCommands, type IssueSubject } from '../issues/useIssueCommands.js';
import {
  findCard,
  firstCard,
  moveHorizontal,
  moveVertical,
  resolveBoardFocus,
  type FocusLane,
} from './board-focus-model.js';
import { useBoardDrag } from './useBoardDrag.js';
import { useBoardRows, type BoardCardRow } from './useBoardRows.js';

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

function cardProps(row: BoardCardRow, state: ViewState): BoardCardProps {
  const shows = (property: ViewState['properties'][number]) => state.properties.includes(property);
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

export function BoardView(props: BoardViewProps) {
  const { scope, viewState, viewKey, href, setViewState } = props;
  const app = useApp();
  const commands = useCommandRegistry();
  const navigate = useNavigate();
  const grid = useRef<VirtualGridHandle>(null);
  const root = useRef<HTMLDivElement>(null);
  const hasFocus = useRef(true);
  const data = useBoardRows(scope, props.passes, viewState, props.source);
  const board = data?.board;
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());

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

  const [focus, setFocus] = useState(() => ({
    key: focusMemory.recall(viewKey)?.focusedId ?? null,
    lanes: focusLanes,
  }));
  if (focus.lanes !== focusLanes) {
    setFocus({
      key:
        focus.lanes === NO_LANES
          ? findCard(focusLanes, focus.key) === null
            ? firstCard(focusLanes)
            : focus.key
          : resolveBoardFocus(focus.lanes, focusLanes, focus.key),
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
  }, [focusedKey, viewKey]);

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
    setCollapsed((before) => {
      const next = new Set(before);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  };
  useCommand(
    'list:toggle-group',
    () => {
      const key = focusedAt === null ? null : (board?.lanes[focusedAt.lane]?.key ?? null);
      if (key !== null) toggleLane(key);
    },
    { when: () => board?.lanes.some((lane) => lane.key !== null) === true },
  );

  const cellAt = (lane: number, column: number) => {
    const columnKey = board?.columns[column]?.key;
    const found = board?.lanes[lane];
    return columnKey === undefined || found === undefined
      ? null
      : { columnKey, laneKey: found.key };
  };
  const drag = useBoardDrag({ scope, state: viewState, grid, cellAt });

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
    // A status column of a team view starts the issue in that status.
    const add =
      addAvailable && status !== undefined && scope.kind === 'team'
        ? () => {
            openComposerWith(
              {
                kind: 'group',
                add: {
                  teamId: scope.teamId,
                  statusId: status.id,
                  statusName: status.name,
                  assignToMe: false,
                },
              },
              (id) => commands.run(id),
            );
          }
        : undefined;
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
        data-card-key={key}
        data-shortcut-scope="issue"
        {...issueMenuProps(row.issueId)}
        onPointerDown={(event) => {
          drag.start(event, row, cellAt(card.lane, card.column));
        }}
      >
        <BoardCard
          {...cardProps(row, viewState)}
          role="option"
          aria-setsize={card.setSize}
          aria-posinset={card.posInSet}
          selected={false}
          focused={key === focusedKey}
          tabIndex={card.tabIndex}
          style={card.style}
          onOpen={() => {
            if (!drag.swallowClick()) open(row);
          }}
        />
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
      <VirtualGrid
        ref={grid}
        aria-label={props.ariaLabel}
        columns={board.columns.length}
        lanes={gridLanes}
        pinned={focusedAt}
        dropTarget={drag.over}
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
    </div>
  );
}
