/**
 * The board's windowed grid (SPEC-020 §3.2, §4.5, AC-17; PLAN-020 S16): columns side by side, each
 * lane's part of a column a listbox of cards. Positions come from `grid-window.ts`.
 */
import {
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from 'react';
import { cx } from '../../internal/cx.js';
import styles from './VirtualGrid.module.css';
import {
  COLUMN_WIDTH,
  GRID_GAP,
  LANE_HEADER_HEIGHT,
  buildGridLayout,
  gridWindow,
  scrollToCard,
  type CardPosition,
  type GridLaneInput,
  type GridViewport,
} from './grid-window.js';

export interface VirtualGridHandle {
  scrollToCard(card: CardPosition): void;
  /** The lane and column under a viewport point, or null outside the cards' area. */
  cellAt(clientX: number, clientY: number): { lane: number; column: number } | null;
}

export interface VirtualCardProps extends CardPosition {
  /** Height and position. Pass it to the card as `style`. */
  style: CSSProperties;
  /** Roving tabindex: 0 for the pinned (focused) card, or the first mounted card. */
  tabIndex: 0 | -1;
  setSize: number;
  posInSet: number;
}

export type VirtualGridProps = {
  columns: number;
  /** Must be memoised: a new array rebuilds every offset. */
  lanes: readonly GridLaneInput[];
  /** One header per column, in order. */
  renderColumnHeader: (column: number) => ReactNode;
  renderLaneHeader?: (lane: number) => ReactNode;
  renderCard: (card: VirtualCardProps) => ReactNode;
  /** The accessible name of a lane's part of a column: "Todo, 12 issues". */
  partLabel: (lane: number, column: number, count: number) => string;
  /** What an empty part shows ("No issues"). */
  renderEmpty?: () => ReactNode;
  pinned?: CardPosition | null;
  /** The cell to mark as the target of a drag. */
  dropTarget?: { readonly lane: number; readonly column: number } | null;
  /** After the last column: the hidden columns list. */
  trailing?: ReactNode;
  /** Names the region ("Active board"). */
  'aria-label': string;
  className?: string;
  ref?: Ref<VirtualGridHandle>;
};

const INITIAL: GridViewport = { scrollTop: 0, scrollLeft: 0, width: 1280, height: 720 };

export function VirtualGrid({
  columns,
  lanes,
  renderColumnHeader,
  renderLaneHeader,
  renderCard,
  partLabel,
  renderEmpty,
  pinned = null,
  dropTarget = null,
  trailing,
  'aria-label': ariaLabel,
  className,
  ref,
}: VirtualGridProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<GridViewport>(INITIAL);
  const layout = useMemo(() => buildGridLayout(columns, lanes), [columns, lanes]);

  const read = useCallback(() => {
    const element = scroller.current;
    if (!element) return;
    setView({
      scrollTop: element.scrollTop,
      scrollLeft: element.scrollLeft,
      width: element.clientWidth || INITIAL.width,
      height: element.clientHeight || INITIAL.height,
    });
  }, []);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [read]);

  useImperativeHandle(
    ref,
    () => ({
      scrollToCard(card: CardPosition) {
        const element = scroller.current;
        if (!element) return;
        const next = scrollToCard(
          layout,
          card,
          {
            scrollTop: element.scrollTop,
            scrollLeft: element.scrollLeft,
            width: element.clientWidth,
            height: element.clientHeight,
          },
          LANE_HEADER_HEIGHT,
        );
        element.scrollTop = next.scrollTop;
        element.scrollLeft = next.scrollLeft;
      },
      cellAt(clientX: number, clientY: number) {
        const element = scroller.current;
        if (!element) return null;
        const box = element.getBoundingClientRect();
        if (
          clientX < box.left ||
          clientX > box.right ||
          clientY < box.top ||
          clientY > box.bottom
        ) {
          return null;
        }
        const x = clientX - box.left + element.scrollLeft;
        // The column headers are above the body, inside the same scroller.
        const y = Math.max(0, clientY - box.top + element.scrollTop - LANE_HEADER_HEIGHT);
        const column = Math.floor(x / (COLUMN_WIDTH + GRID_GAP));
        if (column < 0 || column >= layout.columns) return null;
        const lane = layout.lanes.findIndex((candidate) => y < candidate.top + candidate.height);
        if (lane < 0) {
          // Below the last card of the board still drops into the last lane.
          return layout.lanes.length === 0 ? null : { lane: layout.lanes.length - 1, column };
        }
        return { lane, column };
      },
    }),
    [layout],
  );

  const parts = gridWindow(layout, view, pinned);
  const firstMounted = parts.find((part) => part.cards.length > 0);
  const stop: CardPosition | null =
    pinned ??
    (firstMounted === undefined
      ? null
      : {
          lane: firstMounted.lane,
          column: firstMounted.column,
          index: firstMounted.cards[0] ?? 0,
        });

  return (
    <div
      ref={scroller}
      role="region"
      aria-label={ariaLabel}
      className={cx(styles.scroller, className)}
      onScroll={read}
    >
      <div className={styles.headers}>
        {Array.from({ length: columns }, (_, column) => (
          <div key={column} className={styles.header}>
            {renderColumnHeader(column)}
          </div>
        ))}
        {trailing}
      </div>
      <div className={styles.body} style={{ height: layout.totalHeight, width: layout.totalWidth }}>
        {layout.lanes.map((lane, index) =>
          lane.key === null ? null : (
            <div key={`lane:${lane.key}`} className={styles.lane} style={{ top: lane.top }}>
              {renderLaneHeader?.(index)}
            </div>
          ),
        )}
        {dropTarget !== null && layout.lanes[dropTarget.lane] !== undefined && (
          <div
            aria-hidden="true"
            className={styles.dropTarget}
            style={{
              left: dropTarget.column * (COLUMN_WIDTH + GRID_GAP),
              top: layout.lanes[dropTarget.lane]?.bodyTop ?? 0,
              height: Math.max(
                (layout.lanes[dropTarget.lane]?.height ?? 0) -
                  (layout.lanes[dropTarget.lane]?.key === null ? 0 : LANE_HEADER_HEIGHT),
                LANE_HEADER_HEIGHT,
              ),
            }}
          />
        )}
        {parts.map((part) => {
          const offsets = layout.lanes[part.lane]?.offsets[part.column];
          const laneKey = layout.lanes[part.lane]?.key ?? '';
          if (part.count === 0) {
            return (
              <div
                key={`part:${laneKey}:${part.column}`}
                className={styles.part}
                style={{ left: part.left, top: part.top }}
              >
                {renderEmpty?.()}
              </div>
            );
          }
          return (
            <div
              key={`part:${laneKey}:${part.column}`}
              role="listbox"
              aria-multiselectable="true"
              aria-label={partLabel(part.lane, part.column, part.count)}
              className={styles.part}
              style={{ left: part.left, top: part.top }}
            >
              {part.cards.map((index) =>
                renderCard({
                  lane: part.lane,
                  column: part.column,
                  index,
                  setSize: part.count,
                  posInSet: index + 1,
                  tabIndex:
                    stop !== null &&
                    stop.lane === part.lane &&
                    stop.column === part.column &&
                    stop.index === index
                      ? 0
                      : -1,
                  style: { position: 'absolute', insetInline: 0, top: offsets?.[index] ?? 0 },
                }),
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
