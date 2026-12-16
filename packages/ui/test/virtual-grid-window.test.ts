// PLAN-020 S16 (AC-17 gate proxy, E24, E25): the board window's arithmetic. NOT RUN (M2 test pause).
import { describe, expect, it } from 'vitest';
import {
  GRID_GAP,
  LANE_HEADER_HEIGHT,
  anchoredScrollTop,
  buildGridLayout,
  gridWindow,
} from '../src/components/VirtualGrid/grid-window.js';

const heights = (count: number, height = 72) => Array.from({ length: count }, () => height);
const view = { scrollTop: 0, scrollLeft: 0, width: 1280, height: 720 };

describe('gridWindow', () => {
  it('mounts a bounded number of cards from a column of 10,000', () => {
    const layout = buildGridLayout(1, [{ key: null, collapsed: false, parts: [heights(10_000)] }]);
    for (const scrollTop of [0, 100_000, 700_000]) {
      const parts = gridWindow(layout, { ...view, scrollTop }, null);
      expect(parts.flatMap((part) => part.cards).length).toBeLessThan(30);
    }
  });

  it('keeps the focused card mounted while it is scrolled out of view', () => {
    const layout = buildGridLayout(1, [{ key: null, collapsed: false, parts: [heights(10_000)] }]);
    const parts = gridWindow(
      layout,
      { ...view, scrollTop: 500_000 },
      { lane: 0, column: 0, index: 0 },
    );
    expect(parts[0]?.cards[0]).toBe(0);
  });

  it('mounts nothing from a collapsed lane', () => {
    const layout = buildGridLayout(1, [{ key: 'a', collapsed: true, parts: [heights(5)] }]);
    expect(layout.totalHeight).toBe(LANE_HEADER_HEIGHT);
    expect(gridWindow(layout, view, null)).toEqual([]);
  });
});

describe('anchoredScrollTop', () => {
  it('moves the scroll position by what changed above the anchor', () => {
    const lane = (first: number) => [
      { key: null, collapsed: false, parts: [[first, ...heights(50)]] },
    ];
    const at = { lane: 0, column: 0, index: 10 };
    expect(
      anchoredScrollTop(
        buildGridLayout(1, lane(72)),
        buildGridLayout(1, lane(132)),
        { before: at, after: at },
        10 * (72 + GRID_GAP),
      ),
    ).toBe(10 * (72 + GRID_GAP) + 60);
  });
});
