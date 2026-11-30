import { VIEW_ICON_CATEGORIES, type ViewIconName } from '@surface/domain';

/** Icons per row. Matches `grid-template-columns` in `ViewIconPicker.module.css`. */
export const ICON_COLUMNS = 8;

export type IconSection = {
  readonly id: string;
  readonly name: string;
  readonly icons: readonly ViewIconName[];
};

/** A cell in the grid: its section and its place inside it. Every section starts a new row. */
export type IconCell = { readonly section: number; readonly index: number };

export type IconKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown' | 'Home' | 'End';

/** The categories with the icons whose name contains `query` (hyphens read as spaces). */
export function iconSections(query: string): readonly IconSection[] {
  const needle = query.trim().toLowerCase().replaceAll('-', ' ');
  return VIEW_ICON_CATEGORIES.map((category) => ({
    id: category.id,
    name: category.name,
    icons: category.icons.filter((name): name is ViewIconName =>
      name.replaceAll('-', ' ').includes(needle),
    ),
  })).filter((section) => section.icons.length > 0);
}

export function iconCellOf(sections: readonly IconSection[], name: ViewIconName): IconCell | null {
  for (const [section, { icons }] of sections.entries()) {
    const index = icons.indexOf(name);
    if (index >= 0) return { section, index };
  }
  return null;
}

export function iconAt(sections: readonly IconSection[], cell: IconCell): ViewIconName | undefined {
  return sections[cell.section]?.icons[cell.index];
}

/**
 * Where an arrow key goes. Each category starts a new row, so Down and Up keep the column and
 * cross into the next or previous category; when that row is shorter, they land on its last icon.
 * Left and Right run on through the categories. At the first and last icon a key that has nowhere
 * to go stays put: the same rules as the emoji picker's `moveCell` (SPEC-021 is silent here).
 */
export function moveIconCell(
  sections: readonly IconSection[],
  cell: IconCell,
  key: IconKey,
): IconCell {
  const size = (section: number) => sections[section]?.icons.length ?? 0;
  const { section, index } = cell;
  const column = index % ICON_COLUMNS;
  switch (key) {
    case 'Home':
      return { section: 0, index: 0 };
    case 'End': {
      const last = sections.length - 1;
      return { section: last, index: size(last) - 1 };
    }
    case 'ArrowRight': {
      if (index + 1 < size(section)) return { section, index: index + 1 };
      return section + 1 < sections.length ? { section: section + 1, index: 0 } : cell;
    }
    case 'ArrowLeft': {
      if (index > 0) return { section, index: index - 1 };
      return section > 0 ? { section: section - 1, index: size(section - 1) - 1 } : cell;
    }
    case 'ArrowDown': {
      if (index + ICON_COLUMNS < size(section)) return { section, index: index + ICON_COLUMNS };
      // A shorter row below, in this category: its last icon.
      const nextRowStart = index - column + ICON_COLUMNS;
      if (nextRowStart < size(section)) return { section, index: size(section) - 1 };
      if (section + 1 >= sections.length) return cell;
      return { section: section + 1, index: Math.min(column, size(section + 1) - 1) };
    }
    case 'ArrowUp': {
      if (index >= ICON_COLUMNS) return { section, index: index - ICON_COLUMNS };
      if (section === 0) return cell;
      const above = size(section - 1);
      const lastRowStart = Math.floor((above - 1) / ICON_COLUMNS) * ICON_COLUMNS;
      return { section: section - 1, index: Math.min(lastRowStart + column, above - 1) };
    }
  }
}
