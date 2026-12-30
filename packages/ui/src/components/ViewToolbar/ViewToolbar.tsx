import { Columns3, List, SlidersHorizontal } from 'lucide-react';
import type { ReactNode, Ref } from 'react';
import { cx } from '../../internal/cx.js';
import { ariaKeyShortcuts } from '../../keys.js';
import { usePlatform } from '../../platform.js';
import { VisuallyHidden } from '../../visually-hidden.js';
import { Button, type ButtonProps } from '../Button/Button.js';
import type { DisplayLayout } from '../DisplayOptions/DisplayOptions.js';
import { IconButton } from '../IconButton/IconButton.js';
import { Popover, PopoverContent, PopoverTrigger } from '../Popover/Popover.js';
import { Tooltip } from '../Tooltip/Tooltip.js';
import styles from './ViewToolbar.module.css';

export type ViewToolbarProps = {
  /** The Filter button and its chips, and Save view: PLAN-021 S13 fills this slot. Empty here. */
  filter?: ReactNode;
  /** The layout on screen, not the saved one (E16: a saved board shows as a list when narrow). */
  layout: DisplayLayout;
  onLayoutChange: (layout: DisplayLayout) => void;
  /** False hides the List and Board buttons on a view that has no board. */
  layoutToggle?: boolean;
  /** Below 768 px the board isn't offered, so the layout toggle is hidden (SPEC-020 §3.2). */
  narrow?: boolean;
  /** A `<DisplayOptions>` element: the popover's body. */
  displayOptions: ReactNode;
  /** Controlled, so `Shift+V` and "Show display options" can open it. */
  displayOpen: boolean;
  onDisplayOpenChange: (open: boolean) => void;
  /** The Display button, e.g. to return focus to it. */
  displayButtonRef?: Ref<HTMLButtonElement>;
  className?: string;
};

/** The Display button is a Popover trigger and a Tooltip trigger at once: both merge onto it. */
function DisplayButton(props: ButtonProps) {
  return (
    <Tooltip content="Display options" shortcut="Shift+V">
      <Button
        variant="secondary"
        size="sm"
        icon={<SlidersHorizontal />}
        className={styles.round}
        {...props}
      >
        <VisuallyHidden>Display</VisuallyHidden>
      </Button>
    </Tooltip>
  );
}

/**
 * The actions at the right of a view header (design-system §3, §5.3), in order: the `filter` slot,
 * the layout toggle (List and Board icon buttons) and the Display button.
 */
export function ViewToolbar({
  filter,
  layout,
  onLayoutChange,
  layoutToggle = true,
  narrow = false,
  displayOptions,
  displayOpen,
  onDisplayOpenChange,
  displayButtonRef,
  className,
}: ViewToolbarProps) {
  const platform = usePlatform();
  const layoutKeys = ariaKeyShortcuts('Mod+B', platform);
  return (
    <div role="group" aria-label="View options" className={cx(styles.root, className)}>
      {filter}
      {!narrow && layoutToggle && (
        <div role="group" aria-label="Layout" className={styles.layout}>
          <Tooltip content="List layout" shortcut="Mod+B">
            <IconButton
              size="sm"
              icon={<List />}
              aria-label="List layout"
              aria-keyshortcuts={layoutKeys}
              aria-pressed={layout === 'list'}
              className={styles.toggle}
              onClick={() => {
                onLayoutChange('list');
              }}
            />
          </Tooltip>
          <Tooltip content="Board layout" shortcut="Mod+B">
            <IconButton
              size="sm"
              icon={<Columns3 />}
              aria-label="Board layout"
              aria-keyshortcuts={layoutKeys}
              aria-pressed={layout === 'board'}
              className={styles.toggle}
              onClick={() => {
                onLayoutChange('board');
              }}
            />
          </Tooltip>
        </div>
      )}
      <Popover open={displayOpen} onOpenChange={onDisplayOpenChange}>
        <PopoverTrigger>
          <DisplayButton ref={displayButtonRef} aria-keyshortcuts="Shift+V" />
        </PopoverTrigger>
        <PopoverContent aria-label="Display options" align="end">
          {displayOptions}
        </PopoverContent>
      </Popover>
    </div>
  );
}
