import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { cx } from '../../internal/cx.js';
import { Button } from '../Button/Button.js';
import { IconButton } from '../IconButton/IconButton.js';
import styles from './BulkActionBar.module.css';

export interface BulkAction {
  readonly id: string;
  /** A verb or the property's name in sentence case ("Status", "Delete"). */
  readonly label: string;
  /** The key that does the same thing, shown as a hint ("S"). */
  readonly shortcut?: string;
  /** Receives the button, so the picker it opens can anchor to it. */
  readonly onAction: (anchor: HTMLElement) => void;
  readonly destructive?: boolean;
  readonly disabled?: boolean;
  /** Why it is disabled, for the title. */
  readonly reason?: string;
}

export interface BulkActionBarProps {
  /** "Bulk actions for 12 issues". */
  readonly label: string;
  /** "12 selected". */
  readonly summary: string;
  readonly actions: readonly BulkAction[];
  /** What clears the selection; the clear button says its key. */
  readonly onClear: () => void;
  /** Where the clear button's key is named ("Esc"). */
  readonly clearShortcut?: string;
  /** Room for what a later slice adds after the actions (More, and Edit on a small screen). */
  readonly trailing?: ReactNode;
  readonly className?: string;
}

/**
 * The floating toolbar of a selection (SPEC-022 §3.3, design-system §5): the count, a clear button
 * and the bulk actions, each opening its picker anchored to it. It follows the list in `Tab` order
 * and has no key of its own. Below 768 px only the count, `trailing` and clear remain.
 */
export function BulkActionBar({
  label,
  summary,
  actions,
  onClear,
  clearShortcut = 'Esc',
  trailing,
  className,
}: BulkActionBarProps) {
  return (
    <div role="toolbar" aria-label={label} className={cx(styles.root, className)}>
      <span className={styles.summary} aria-live="polite">
        {summary}
      </span>
      <IconButton
        aria-label={`Clear selection (${clearShortcut})`}
        icon={<X size={16} />}
        size="sm"
        onClick={onClear}
      />
      <span className={styles.separator} aria-hidden="true" />
      <span className={styles.actions}>
        {actions.map((action) => (
          <Button
            key={action.id}
            size="sm"
            variant={action.destructive === true ? 'danger' : 'ghost'}
            {...(action.shortcut === undefined ? {} : { shortcut: action.shortcut })}
            disabled={action.disabled === true}
            {...(action.reason === undefined ? {} : { title: action.reason })}
            onClick={(event) => {
              action.onAction(event.currentTarget);
            }}
          >
            {action.label}
          </Button>
        ))}
      </span>
      {trailing !== undefined && <span className={styles.trailing}>{trailing}</span>}
    </div>
  );
}
