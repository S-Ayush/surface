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
