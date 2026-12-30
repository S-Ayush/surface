import { ArrowDownUp, ChevronDown, Columns3, List } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { cx } from '../../internal/cx.js';
import { VisuallyHidden } from '../../visually-hidden.js';
import { Button } from '../Button/Button.js';
import { IconButton } from '../IconButton/IconButton.js';
import { Menu } from '../Menu/Menu.js';
import { SegmentedControl } from '../SegmentedControl/SegmentedControl.js';
import { Switch } from '../Switch/Switch.js';
import { Tooltip } from '../Tooltip/Tooltip.js';
import styles from './DisplayOptions.module.css';

export type DisplayLayout = 'list' | 'board';

export type DisplayChoice = { value: string; label: string };

/** One choice. The page decides which choices apply (SPEC-020 §3.1 item 4); this only shows them. */
export type DisplaySelect = {
  value: string;
  choices: readonly DisplayChoice[];
  onChange: (value: string) => void;
};

export type DisplayProperty = {
  /** Stable key handed back to `onPropertyToggle`. */
  id: string;
  /** The chip's text, e.g. "Labels"; its accessible name is "Show Labels". */
  label: string;
  shown: boolean;
};

export type DisplayOptionsProps = {
  /**
   * The layout on screen, not the saved one: below 768 px a saved `board` shows as a list, so the
   * page passes `list` then (SPEC-020 §3.2 item 5, E16). It decides the Columns and Rows names.
   */
  layout: DisplayLayout;
  onLayoutChange: (layout: DisplayLayout) => void;
  /** False hides Layout on a view that has no board. */
  layoutToggle?: boolean;
  /** Below 768 px Layout and Display properties are hidden (SPEC-020 §7.3). */
  narrow?: boolean;
  /** Named "Grouping", or "Columns" on a board. */
  grouping: DisplaySelect;
  /** Omit it while grouping is None: hidden, not disabled. Named "Sub-grouping", or "Rows" on a board. */
  subGrouping?: DisplaySelect;
  ordering: DisplaySelect;
  reversed: boolean;
  onReversedChange: (reversed: boolean) => void;
  /** Manual order can't be reversed: the button stays, disabled, with its reason. */
  reverseDisabled?: boolean;
  /** Omit it on views that hold no completed issues (Active, Backlog). */
  completed?: DisplaySelect;
  /** Omit it while grouping is None. Named "Show empty columns" on a board. */
  showEmpty?: { checked: boolean; onCheckedChange: (checked: boolean) => void };
  /** "Show sub-issues" (SPEC-030 §3). */
  subIssues?: { checked: boolean; onCheckedChange: (checked: boolean) => void };
  properties: readonly DisplayProperty[];
  onPropertyToggle: (id: string, shown: boolean) => void;
  /** The footer slot: PLAN-021 S16 passes the handlers (SPEC-021 §3.6). */
  showReset?: boolean;
  onReset?: () => void;
  showSetDefault?: boolean;
  onSetDefault?: () => void;
  /** Extra footer content after the two buttons. */
  footer?: ReactNode;
  className?: string;
};

export const REVERSE_DISABLED_REASON = "Manual order can't be reversed.";

const LAYOUT_OPTIONS = [
  { value: 'list', label: 'List', icon: <List /> },
  { value: 'board', label: 'Board', icon: <Columns3 /> },
] as const;

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.field}>
      <span className={styles.label}>{label}</span>
      <div className={styles.control}>{children}</div>
    </div>
  );
}

/** One choice from a few, as a menu; its button says the property and the current choice. */
function Select({ label, select }: { label: string; select: DisplaySelect }) {
  const current = select.choices.find((choice) => choice.value === select.value)?.label ?? '';
  return (
    <Menu
      align="end"
      trigger={
        <Button size="sm" className={styles.select} aria-label={`${label}: ${current}`}>
          {current}
          <ChevronDown aria-hidden="true" className={styles.chevron} />
        </Button>
      }
      items={[
        {
          type: 'radio',
          label,
          value: select.value,
          options: select.choices,
          onValueChange: select.onChange,
        },
      ]}
    />
  );
}

/**
 * The body of the Display options popover (SPEC-020 §3.1). Presentational: every change calls a
 * handler at once, there is no Apply. Compose it inside a `PopoverContent`; `ViewToolbar` does.
 */
export function DisplayOptions({
  layout,
  onLayoutChange,
  layoutToggle = true,
  narrow = false,
  grouping,
  subGrouping,
  ordering,
  reversed,
  onReversedChange,
  reverseDisabled = false,
  completed,
  showEmpty,
  subIssues,
  properties,
  onPropertyToggle,
  showReset = false,
  onReset,
  showSetDefault = false,
  onSetDefault,
  footer,
  className,
}: DisplayOptionsProps) {
  const ids = useId();
  const board = layout === 'board';
  const reasonId = `${ids}-reverse-reason`;
  const hasFooter = showReset || showSetDefault || footer !== undefined;
  return (
    <div className={cx(styles.root, className)}>
      {!narrow && layoutToggle && (
        <div className={styles.field}>
          <span className={styles.label}>Layout</span>
          <div className={styles.control}>
            <SegmentedControl
              aria-label="Layout"
              size="sm"
              value={layout}
              onValueChange={onLayoutChange}
              options={LAYOUT_OPTIONS}
            />
          </div>
        </div>
      )}
      <Field label={board ? 'Columns' : 'Grouping'}>
        <Select label={board ? 'Columns' : 'Grouping'} select={grouping} />
      </Field>
      {subGrouping !== undefined && (
        <Field label={board ? 'Rows' : 'Sub-grouping'}>
          <Select label={board ? 'Rows' : 'Sub-grouping'} select={subGrouping} />
        </Field>
      )}
      <Field label="Ordering">
        <Select label="Ordering" select={ordering} />
        <Tooltip content={reverseDisabled ? REVERSE_DISABLED_REASON : 'Reverse order'}>
          <IconButton
            size="sm"
            className={styles.reverse}
            icon={<ArrowDownUp />}
            aria-label="Reverse order"
            aria-pressed={reversed}
            aria-disabled={reverseDisabled || undefined}
            aria-describedby={reverseDisabled ? reasonId : undefined}
            onClick={() => {
              if (!reverseDisabled) onReversedChange(!reversed);
            }}
          />
        </Tooltip>
        {reverseDisabled && (
          <VisuallyHidden id={reasonId}>{REVERSE_DISABLED_REASON}</VisuallyHidden>
        )}
      </Field>
      {completed !== undefined && (
        <Field label="Completed issues">
          <Select label="Completed issues" select={completed} />
        </Field>
      )}
      {showEmpty !== undefined && (
        <div className={styles.field}>
          <Switch
            label={board ? 'Show empty columns' : 'Show empty groups'}
            checked={showEmpty.checked}
            onCheckedChange={showEmpty.onCheckedChange}
          />
        </div>
      )}
      {subIssues !== undefined && (
        <div className={styles.field}>
          <Switch
            label="Show sub-issues"
            checked={subIssues.checked}
            onCheckedChange={subIssues.onCheckedChange}
          />
        </div>
      )}
      {!narrow && properties.length > 0 && (
        <div className={styles.properties} role="group" aria-labelledby={`${ids}-props`}>
          <span className={styles.label} id={`${ids}-props`}>
            Display properties
          </span>
          <div className={styles.chips}>
            {properties.map((property) => (
              <button
                key={property.id}
                type="button"
                className={styles.chip}
                aria-pressed={property.shown}
                aria-label={`Show ${property.label}`}
                onClick={() => {
                  onPropertyToggle(property.id, !property.shown);
                }}
              >
                {property.label}
              </button>
            ))}
          </div>
        </div>
      )}
      {hasFooter && (
        <div className={styles.footer}>
          {showReset && (
            <Button size="sm" variant="ghost" onClick={onReset}>
              Reset to default
            </Button>
          )}
          {showSetDefault && (
            <Button size="sm" variant="ghost" onClick={onSetDefault}>
              Set as default
            </Button>
          )}
          {footer}
        </div>
      )}
    </div>
  );
}
