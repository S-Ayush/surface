import type { ComponentPropsWithRef, ReactNode } from 'react';
import { cx } from '../../internal/cx.js';
import styles from './FilterBar.module.css';

export type FilterBarProps = Omit<
  ComponentPropsWithRef<'div'>,
  'children' | 'role' | 'aria-label' | 'aria-orientation'
> & {
  /** The chips, in bar order. */
  children: ReactNode;
  /** After the chips: Clear, Save ▾ (PLAN-021 S16, S18). Their buttons carry `data-filter-part`. */
  trailing?: ReactNode;
  /** Below 768 px the bar scrolls sideways instead of wrapping (SPEC-021 §7.3). */
  narrow?: boolean;
};

/**
 * The chips under the view header (SPEC-021 §3.2, §7.4): a `toolbar` named "Filters". Its element
 * carries `data-shortcut-scope="filter-bar"`, so the `←`/`→`, `Home`/`End`, `Enter` and
 * `Backspace`/`Delete` bindings act only while focus is inside it and never reach the list (§3.9).
 * It wraps to two lines, then scrolls. The keys are commands the host registers.
 */
export function FilterBar({
  children,
  trailing,
  narrow = false,
  className,
  ...rest
}: FilterBarProps) {
  return (
    <div
      {...rest}
      role="toolbar"
      aria-label="Filters"
      aria-orientation="horizontal"
      data-shortcut-scope="filter-bar"
      className={cx(styles.root, narrow && styles.narrow, className)}
    >
      {children}
      {trailing}
    </div>
  );
}
