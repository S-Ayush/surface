/**
 * The presentational parts of a board around its cards (SPEC-020 §3.2, §7; PLAN-020 S16): a column
 * header, a swimlane header, the hidden columns list, the empty column and the drop indicator. No
 * store: the page decides what each does.
 */
import { ChevronDown, ChevronRight, EyeOff, MoreHorizontal, Plus } from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';
import { Button } from '../Button/Button.js';
import { IconButton } from '../IconButton/IconButton.js';
import { Menu } from '../Menu/Menu.js';
import styles from './BoardColumn.module.css';

export type BoardColumnHeaderProps = {
  name: string;
  /** The issue count, or the estimate sum as shown ("12 pts"). */
  count: ReactNode;
  icon?: ReactNode;
  /** Absent where the column can't take a new issue. */
  onAdd?: () => void;
  /** Absent where the column can't be hidden. */
  onHide?: () => void;
};

export function BoardColumnHeader({ name, count, icon, onAdd, onHide }: BoardColumnHeaderProps) {
  return (
    <div className={styles.header}>
      {icon}
      <span className={styles.name}>{name}</span>
      <span className={styles.count}>{count}</span>
      <span className={styles.spacer} />
      {onHide !== undefined && (
        <Menu
          align="end"
          trigger={
            <IconButton size="sm" icon={<MoreHorizontal />} aria-label={`${name} column options`} />
          }
          items={[{ type: 'item', label: 'Hide column', icon: <EyeOff />, onSelect: onHide }]}
        />
      )}
      {onAdd !== undefined && (
        <IconButton
          size="sm"
          icon={<Plus />}
          aria-label={`Create issue in ${name}`}
          onClick={onAdd}
        />
      )}
    </div>
  );
}

export type SwimlaneHeaderProps = {
  name: string;
  count: number;
  icon?: ReactNode;
  collapsed: boolean;
  onToggle: () => void;
};

export function SwimlaneHeader({ name, count, icon, collapsed, onToggle }: SwimlaneHeaderProps) {
  const Chevron = collapsed ? ChevronRight : ChevronDown;
  return (
    <button type="button" className={styles.lane} aria-expanded={!collapsed} onClick={onToggle}>
      <Chevron aria-hidden="true" width="1em" height="1em" />
      {icon}
      <span className={styles.name}>{name}</span>
      <span className={styles.count}>{count}</span>
    </button>
  );
}

export type HiddenColumn = {
  key: string;
  name: string;
  count: number;
};

export type HiddenColumnsProps = {
  columns: readonly HiddenColumn[];
  onShow: (key: string) => void;
  /** The column a drag is over. */
  dropKey?: string | null;
  /** Attributes for one entry's element, so a host can give it a context menu. */
  itemProps?: (column: HiddenColumn) => Record<`data-${string}`, string>;
};

export function HiddenColumns({ columns, onShow, dropKey = null, itemProps }: HiddenColumnsProps) {
  if (columns.length === 0) return null;
  return (
    <div className={styles.hidden} role="group" aria-label="Hidden columns">
      {columns.map((column) => (
        <div
          key={column.key}
          className={styles.hiddenRow}
          data-hidden-column={column.key}
          data-drop={column.key === dropKey || undefined}
          {...itemProps?.(column)}
        >
          <span className={styles.name}>{column.name}</span>
          <span className={styles.count}>{column.count}</span>
          <Button
            variant="ghost"
            size="sm"
            aria-label={`Show column ${column.name}`}
            onClick={() => {
              onShow(column.key);
            }}
          >
            Show column
          </Button>
        </div>
      ))}
    </div>
  );
}

export function BoardEmptyColumn() {
  return <p className={styles.empty}>No issues</p>;
}

export function DropIndicator({ style }: { style?: CSSProperties }) {
  return <div className={styles.drop} aria-hidden="true" style={style} />;
}
