import { Popover as RadixPopover } from 'radix-ui';
import type { ReactElement, ReactNode } from 'react';
import { cx } from '../../internal/cx.js';
import { useAnchoredLayer } from '../../overlays/layer.js';
import styles from './Popover.module.css';

/** Gap to the anchor and to the viewport edge in px (Radix takes numbers; both on the 4 px grid). */
export const OVERLAY_SIDE_OFFSET = 4;
export const OVERLAY_COLLISION_PADDING = 8;

export type PopoverProps = {
  children: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
};

/**
 * design-system §5.2: anchored, flips on collision, closes on `Esc` and outside click, and returns
 * focus to the trigger. Compose with <PopoverTrigger> (or <PopoverAnchor>) and <PopoverContent>.
 */
export function Popover(props: PopoverProps) {
  return <RadixPopover.Root {...props} />;
}

/** A single focusable element that toggles the popover. */
export function PopoverTrigger({ children }: { children: ReactElement }) {
  return <RadixPopover.Trigger asChild>{children}</RadixPopover.Trigger>;
}

/** Positions the popover against something other than the trigger (e.g. a row, for pickers). */
export function PopoverAnchor({ children }: { children: ReactElement }) {
  return <RadixPopover.Anchor asChild>{children}</RadixPopover.Anchor>;
}

/** The content is a dialog, so it needs a name: a visible heading's id, or a label. */
type PopoverNaming = { 'aria-label': string } | { 'aria-labelledby': string };

export type PopoverContentProps = PopoverNaming & {
  children: ReactNode;
  side?: 'top' | 'right' | 'bottom' | 'left';
  align?: 'start' | 'center' | 'end';
  className?: string;
  /**
   * Asked as the popover closes: `false` leaves focus where it is, because the owner moves it
   * (a filter chip removed from its own menu, PLAN-021 S13). Default: focus returns as usual.
   */
  shouldRestoreFocus?: () => boolean;
  /**
   * Stays open while focus is in a dialog opened over it, so the command menu can act on what the
   * popover holds (the filter builder, SPEC-021 §3.11 item 7). A click elsewhere still closes it.
   */
  stayUnderDialog?: boolean;
};

export function PopoverContent({
  children,
  side = 'bottom',
  align = 'start',
  className,
  shouldRestoreFocus,
  stayUnderDialog = false,
  ...naming
}: PopoverContentProps) {
  const layer = useAnchoredLayer(
    'popover',
    shouldRestoreFocus === undefined ? {} : { shouldRestore: shouldRestoreFocus },
  );
  return (
    <RadixPopover.Portal>
      <RadixPopover.Content
        className={cx(styles.content, className)}
        side={side}
        align={align}
        sideOffset={OVERLAY_SIDE_OFFSET}
        collisionPadding={OVERLAY_COLLISION_PADDING}
        onCloseAutoFocus={layer.onCloseAutoFocus}
        onFocusOutside={(event) => {
          const target = event.target;
          if (stayUnderDialog && target instanceof Element && target.closest('[role="dialog"]')) {
            event.preventDefault();
          }
        }}
        onInteractOutside={(event) => {
          if (!event.defaultPrevented) layer.onInteractOutside();
        }}
        {...naming}
      >
        {layer.marker}
        {children}
      </RadixPopover.Content>
    </RadixPopover.Portal>
  );
}
