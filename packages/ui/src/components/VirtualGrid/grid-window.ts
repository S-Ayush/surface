/**
 * The arithmetic of the board's two-axis window (SPEC-020 §4.5, AC-17; PLAN-020 S16). Card heights
 * are computed (`cardHeight`), so every position comes from prefix sums and a binary search, and
 * nothing is measured.
 */
import { buildOffsets, indexAt } from '../VirtualList/window.js';

/** The numbers behind `--board-column-width`, `--lane-header-height` and `--space-8` (the gaps). */
export const COLUMN_WIDTH = 320;
export const LANE_HEADER_HEIGHT = 36;
export const GRID_GAP = 8;
/** Cards kept mounted beyond each edge of the view, per column part. */
export const GRID_OVERSCAN = 4;
/** The room "No issues" takes in an empty column. */
export const EMPTY_PART_HEIGHT = 36;

export interface GridLaneInput {
  /** Null for a board without swimlanes: one lane with no header. */
  readonly key: string | null;
  readonly collapsed: boolean;
  /** Per visible column, the heights of its cards in this lane, without gaps. */
  readonly parts: readonly (readonly number[])[];
}

export interface LaneLayout {
  readonly key: string | null;
  readonly collapsed: boolean;
  /** Top of the lane, its header included. */
  readonly top: number;
  /** Top of the lane's cards. */
  readonly bodyTop: number;
  readonly height: number;
  /** Per column: `offsets[i]` is the top of card i inside the body, gaps included. */
  readonly offsets: readonly Float64Array[];
}

export interface GridLayout {
  readonly lanes: readonly LaneLayout[];
  readonly columns: number;
  readonly totalHeight: number;
  readonly totalWidth: number;
}

export function buildGridLayout(columns: number, lanes: readonly GridLaneInput[]): GridLayout {
  const out: LaneLayout[] = [];
  let top = 0;
  for (const lane of lanes) {
    const headerHeight = lane.key === null ? 0 : LANE_HEADER_HEIGHT;
    const offsets = lane.parts.map((heights) =>
      buildOffsets(heights.map((height) => height + GRID_GAP)),
    );
    let body = 0;
    if (!lane.collapsed) {
      for (const table of offsets) body = Math.max(body, table[table.length - 1] ?? 0);
      body = Math.max(body, EMPTY_PART_HEIGHT);
    }
    out.push({
      key: lane.key,
      collapsed: lane.collapsed,
      top,
      bodyTop: top + headerHeight,
      height: headerHeight + body,
      offsets,
    });
    top += headerHeight + body;
  }
  return {
    lanes: out,
    columns,
    totalHeight: top,
    totalWidth: columns === 0 ? 0 : columns * (COLUMN_WIDTH + GRID_GAP) - GRID_GAP,
  };
}

export interface GridViewport {
  readonly scrollTop: number;
  readonly scrollLeft: number;
  readonly width: number;
  readonly height: number;
}

export interface CardPosition {
  readonly lane: number;
  readonly column: number;
  readonly index: number;
}

export interface GridPartWindow {
  readonly lane: number;
  readonly column: number;
  readonly left: number;
  readonly top: number;
  readonly count: number;
  /** Indices of the cards to mount, ascending. */
  readonly cards: readonly number[];
}

/** The parts to render: every column of each lane in view, with only the cards near the view. */
export function gridWindow(
  layout: GridLayout,
  view: GridViewport,
  pinned: CardPosition | null,
  overscan: number = GRID_OVERSCAN,
): GridPartWindow[] {
  const stride = COLUMN_WIDTH + GRID_GAP;
  const firstColumn = Math.max(0, Math.floor(view.scrollLeft / stride) - 1);
  const lastColumn = Math.min(
    layout.columns - 1,
    Math.floor((view.scrollLeft + view.width) / stride) + 1,
  );
  const parts: GridPartWindow[] = [];
  layout.lanes.forEach((lane, laneIndex) => {
    if (lane.collapsed) return;
    const inView =
      lane.top < view.scrollTop + view.height && lane.top + lane.height > view.scrollTop;
    lane.offsets.forEach((offsets, column) => {
      const count = offsets.length - 1;
      const cards: number[] = [];
      if (inView && column >= firstColumn && column <= lastColumn && count > 0) {
        const from = view.scrollTop - lane.bodyTop;
        const to = from + view.height;
        if (to >= 0 && from < (offsets[count] ?? 0)) {
          const start = Math.max(0, indexAt(offsets, from) - overscan);
          const end = Math.min(count, indexAt(offsets, to) + 1 + overscan);
          for (let i = start; i < end; i++) cards.push(i);
        }
      }
      const pin =
        pinned !== null &&
        pinned.lane === laneIndex &&
        pinned.column === column &&
        pinned.index >= 0 &&
        pinned.index < count
          ? pinned.index
          : null;
      if (pin !== null && !cards.includes(pin)) {
        cards.push(pin);
        cards.sort((a, b) => a - b);
      }
      if (cards.length === 0 && !(inView && count === 0)) return;
      parts.push({
        lane: laneIndex,
        column,
        left: column * stride,
        top: lane.bodyTop,
        count,
        cards,
      });
    });
  });
  return parts;
}

/** The scroll position that brings a card fully into view with the least movement. */
export function scrollToCard(
  layout: GridLayout,
  card: CardPosition,
  view: GridViewport,
  /** Height kept free at the top for the sticky column headers. */
  topInset: number,
): { scrollTop: number; scrollLeft: number } {
  const lane = layout.lanes[card.lane];
  const offsets = lane?.offsets[card.column];
  if (lane === undefined || offsets === undefined) {
    return { scrollTop: view.scrollTop, scrollLeft: view.scrollLeft };
  }
  const top = lane.bodyTop + (offsets[card.index] ?? 0);
  const bottom = lane.bodyTop + (offsets[card.index + 1] ?? 0) - GRID_GAP;
  const visible = view.height - topInset;
  let scrollTop = view.scrollTop;
  if (top < scrollTop) scrollTop = top;
  else if (bottom > scrollTop + visible) scrollTop = Math.min(top, bottom - visible);
  const left = card.column * (COLUMN_WIDTH + GRID_GAP);
  let scrollLeft = view.scrollLeft;
  if (left < scrollLeft) scrollLeft = left;
  else if (left + COLUMN_WIDTH + 2 * GRID_GAP > scrollLeft + view.width) {
    // The board's side padding is on both sides of the columns.
    scrollLeft = Math.min(left, left + COLUMN_WIDTH + 2 * GRID_GAP - view.width);
  }
  return { scrollTop: Math.max(0, scrollTop), scrollLeft: Math.max(0, scrollLeft) };
}

/**
 * E25: the scroll position that keeps the card at `anchor` where it was after heights above it
 * changed. Both layouts must hold the card at that position.
 */
export function anchoredScrollTop(
  before: GridLayout,
  after: GridLayout,
  anchor: { readonly before: CardPosition; readonly after: CardPosition },
  scrollTop: number,
): number {
  const topOf = (layout: GridLayout, card: CardPosition): number | undefined => {
    const lane = layout.lanes[card.lane];
    const offset = lane?.offsets[card.column]?.[card.index];
    return lane === undefined || offset === undefined ? undefined : lane.bodyTop + offset;
  };
  const was = topOf(before, anchor.before);
  const is = topOf(after, anchor.after);
  if (was === undefined || is === undefined) return scrollTop;
  return Math.max(0, scrollTop + is - was);
}
