// PLAN-021 S17: arrow keys in the view icon grid. Each category starts a new row, so Down and Up
// keep the column across categories; a shorter row below or above lands on its last icon; at the
// first and last icon a key with nowhere to go stays put (as the emoji picker's `moveCell` does).
import type { ViewIconName } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import {
  iconAt,
  iconCellOf,
  iconSections,
  moveIconCell,
  type IconKey,
} from '../src/components/ViewIcon/icon-grid.js';

/** The icon reached by pressing `key` on `from`. */
function press(sections: ReturnType<typeof iconSections>, from: ViewIconName, key: IconKey) {
  const cell = iconCellOf(sections, from);
  if (cell === null) throw new Error(`${from} is not in the grid`);
  return iconAt(sections, moveIconCell(sections, cell, key));
}

describe('the full grid', () => {
  const all = iconSections('');

  // Views: layers layout-list list-checks list-filter funnel inbox folder folder-open | archive
  // bookmark eye search. Work starts target crosshair flag rocket zap flame lightbulb bug | wrench.
  it('goes down a row inside a category', () => {
    expect(press(all, 'layers', 'ArrowDown')).toBe('archive');
    expect(press(all, 'list-filter', 'ArrowDown')).toBe('search');
  });

  it('lands on the last icon of a shorter row below', () => {
    expect(press(all, 'funnel', 'ArrowDown')).toBe('search');
    expect(press(all, 'folder-open', 'ArrowDown')).toBe('search');
  });

  it('crosses into the next category, keeping the column', () => {
    expect(press(all, 'archive', 'ArrowDown')).toBe('target');
    expect(press(all, 'search', 'ArrowDown')).toBe('rocket');
    expect(press(all, 'eye', 'ArrowDown')).toBe('flag');
  });

  it('crosses into the previous category, on its last row and in the same column', () => {
    expect(press(all, 'target', 'ArrowUp')).toBe('archive');
    expect(press(all, 'rocket', 'ArrowUp')).toBe('search');
    // Column 7 of the row above has no icon: its last one.
    expect(press(all, 'bug', 'ArrowUp')).toBe('search');
  });

  it('goes up a row inside a category', () => {
    expect(press(all, 'search', 'ArrowUp')).toBe('list-filter');
    expect(press(all, 'archive', 'ArrowUp')).toBe('layers');
  });

  it('runs Left and Right on through the categories', () => {
    expect(press(all, 'folder-open', 'ArrowRight')).toBe('archive');
    expect(press(all, 'search', 'ArrowRight')).toBe('target');
    expect(press(all, 'target', 'ArrowLeft')).toBe('search');
    expect(press(all, 'archive', 'ArrowLeft')).toBe('folder-open');
  });

  it('stays on the same icon at the first and last icon', () => {
    expect(press(all, 'layers', 'ArrowUp')).toBe('layers');
    expect(press(all, 'layout-list', 'ArrowUp')).toBe('layout-list');
    expect(press(all, 'layers', 'ArrowLeft')).toBe('layers');
    expect(press(all, 'compass', 'ArrowDown')).toBe('compass');
    expect(press(all, 'compass', 'ArrowRight')).toBe('compass');
  });

  it('stays in the last row of the last category on Down', () => {
    // Things ends with map-pin and compass: both are on its last (full) row.
    expect(press(all, 'map-pin', 'ArrowDown')).toBe('map-pin');
  });

  it('jumps to the first and last icon with Home and End', () => {
    expect(press(all, 'rocket', 'Home')).toBe('layers');
    expect(press(all, 'rocket', 'End')).toBe('compass');
  });
});

describe('search results', () => {
  it('keeps only the icons whose name contains the query, hyphens read as spaces', () => {
    const results = iconSections(' Folder open ');
    expect(results.map((section) => section.icons)).toEqual([['folder-open']]);
  });

  it('is empty when nothing matches', () => {
    expect(iconSections('zzzz')).toEqual([]);
  });

  // "pen" is in folder-open (Views), book-open (People and talk) and pen (Things): one icon each.
  describe('across categories with one icon each', () => {
    const results = iconSections('pen');

    it('lists them in category order', () => {
      expect(results.map((section) => section.icons)).toEqual([
        ['folder-open'],
        ['book-open'],
        ['pen'],
      ]);
    });

    it('moves Down and Up between them, and stays at the ends', () => {
      expect(press(results, 'folder-open', 'ArrowDown')).toBe('book-open');
      expect(press(results, 'book-open', 'ArrowDown')).toBe('pen');
      expect(press(results, 'pen', 'ArrowDown')).toBe('pen');
      expect(press(results, 'pen', 'ArrowUp')).toBe('book-open');
      expect(press(results, 'folder-open', 'ArrowUp')).toBe('folder-open');
    });

    it('moves Left and Right between them, and Home and End to the ends', () => {
      expect(press(results, 'folder-open', 'ArrowRight')).toBe('book-open');
      expect(press(results, 'pen', 'ArrowLeft')).toBe('book-open');
      expect(press(results, 'book-open', 'Home')).toBe('folder-open');
      expect(press(results, 'book-open', 'End')).toBe('pen');
    });
  });

  // "circle" matches circle-check, circle-dot, circle-alert and circle-help: one short row.
  it('stays put on Down and Up inside a single short row', () => {
    const results = iconSections('circle');
    expect(results).toHaveLength(1);
    expect(press(results, 'circle-dot', 'ArrowDown')).toBe('circle-dot');
    expect(press(results, 'circle-dot', 'ArrowUp')).toBe('circle-dot');
    expect(press(results, 'circle-dot', 'ArrowRight')).toBe('circle-alert');
  });
});
