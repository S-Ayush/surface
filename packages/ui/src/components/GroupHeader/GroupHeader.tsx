import { ChevronDown, ChevronRight, Plus } from 'lucide-react';
import type { CSSProperties, KeyboardEvent, ReactNode } from 'react';
import { cx } from '../../internal/cx.js';
import styles from './GroupHeader.module.css';

export type GroupHeaderProps = {
  /** The group's name ("In Progress"). */
  name: string;
  count: number;
  /** How many of the group's issues are selected; shown while it is collapsed (SPEC-022 §3.1). */
  selectedCount?: number;
  /**
   * 1 for a group, 2 for a sub-group (SPEC-020 §3.3). `aria-level` follows it; rows under a
   * sub-group are level 3. Default 1.
   */
  level?: 1 | 2;
  /** What the count shows (SPEC-020 §3.3, `groupCount`): the number of issues, or their estimate sum. Default issues. */
  countMode?: 'issues' | 'estimate';
  /** The estimate sum as shown, "12 pts". Shown in `estimate` mode. */
  estimateLabel?: string;
  /**
   * Clicking the count toggles issues and estimate sum. Leave it out where no team of the view
   * has estimates: the count is then plain text.
   */
  onToggleCountMode?: () => void;
  /** The header's key, its group path (SPEC-020 §3.3). Rendered as `data-row-key`. */
  rowKey?: string;
  /** StatusIcon (or another group icon). */
  icon?: ReactNode;
  collapsed: boolean;
  onToggle: () => void;
  /** Shows the `+` button; absent where the group can't take a new issue. */
  onAdd?: () => void;
  /** 1-based position in the grid: `aria-rowindex`. */
  rowIndex: number;
  /** Roving tabindex from VirtualList. */
  tabIndex?: 0 | -1;
  focused?: boolean;
  /** Draw the keyboard-focus treatment for a focused header (the list turns it off until the first key press). Default true. */
  showFocus?: boolean;
  style?: CSSProperties;
  className?: string;
};

/**
 * Enter and Space activate a button, so they stay with it: the document's shortcut handler would
 * also collapse the group or open a row. Other keys keep reaching the shortcuts.
 */
const keepActivationKey = (event: KeyboardEvent<HTMLElement>) => {
  if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
};

const plural = (count: number) => `${count} ${count === 1 ? 'issue' : 'issues'}`;

/**
 * A group's header row (design-system §5.3): icon, name, count, collapse (click, or `T` from the
 * list's keys) and add. Level 2 is a sub-group's header (SPEC-020 §3.3); the count toggles issues and
 * estimate sum when `onToggleCountMode` is set. It is a grid row named like "In Progress, 12 issues, collapsed" (SPEC-012 §7.4).
 */
export function GroupHeader({
  name,
  count,
  selectedCount = 0,
  level = 1,
  countMode = 'issues',
  estimateLabel,
  onToggleCountMode,
  rowKey,
  icon,
  collapsed,
  onToggle,
  onAdd,
  rowIndex,
  tabIndex = -1,
  focused = false,
  showFocus = true,
  style,
  className,
}: GroupHeaderProps) {
  const showEstimate = countMode === 'estimate' && estimateLabel !== undefined;
  const countText = showEstimate ? estimateLabel : String(count);
  const Chevron = collapsed ? ChevronRight : ChevronDown;
  return (
    <div
      role="row"
      aria-rowindex={rowIndex}
      aria-level={level}
      data-row-key={rowKey}
      aria-expanded={!collapsed}
      aria-label={`${name}, ${plural(count)}${showEstimate ? `, ${estimateLabel}` : ''}, ${collapsed ? 'collapsed' : 'expanded'}${collapsed && selectedCount > 0 ? `, ${String(selectedCount)} selected` : ''}`}
      tabIndex={tabIndex}
      data-focused={focused || undefined}
      data-focus-visible={(focused && showFocus) || undefined}
      className={cx(styles.root, level === 2 && styles.level2, className)}
      style={style}
      onClick={onToggle}
    >
      <div role="gridcell" className={styles.cell}>
        <Chevron aria-hidden="true" className={styles.chevron} />
        {icon !== undefined && <span className={styles.icon}>{icon}</span>}
        <span className={styles.name}>{name}</span>
        {onToggleCountMode ? (
          <button
            type="button"
            className={cx(styles.count, styles.countToggle)}
            tabIndex={-1}
            onKeyDown={keepActivationKey}
            onKeyUp={keepActivationKey}
            aria-label={
              showEstimate
                ? `${countText}. Show issue count`
                : `${plural(count)}. Show estimate sum`
            }
            onClick={(event) => {
              event.stopPropagation();
              onToggleCountMode();
            }}
          >
            {countText}
          </button>
        ) : (
          <span className={styles.count}>{countText}</span>
        )}
        {collapsed && selectedCount > 0 && (
          <span className={styles.count}>{`${String(selectedCount)} selected`}</span>
        )}
        {onAdd && (
          <button
            type="button"
            className={styles.add}
            tabIndex={-1}
            onKeyDown={keepActivationKey}
            onKeyUp={keepActivationKey}
            aria-label={`Add issue to ${name}`}
            onClick={(event) => {
              event.stopPropagation();
              onAdd();
            }}
          >
            <Plus aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
