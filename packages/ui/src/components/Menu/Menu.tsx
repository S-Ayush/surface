import { Check, ChevronRight } from 'lucide-react';
import { ContextMenu as RadixContextMenu, DropdownMenu as RadixDropdownMenu } from 'radix-ui';
import {
  useEffect,
  useId,
  useRef,
  type ComponentType,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { ariaKeyShortcuts } from '../../keys.js';
import { LayerMarker, useAnchoredLayer } from '../../overlays/layer.js';
import { usePlatform } from '../../platform.js';
import { VisuallyHidden } from '../../visually-hidden.js';
import { Kbd } from '../Kbd/Kbd.js';
import { OVERLAY_COLLISION_PADDING, OVERLAY_SIDE_OFFSET } from '../Popover/Popover.js';
import styles from './Menu.module.css';

type Shortcut = string | readonly string[];

/**
 * One list of actions, rendered by both <Menu> (the `⋯` button) and <ContextMenu> (right-click),
 * so the two always offer the same items (design-system §5.2, FR-NAV-11).
 */
export type MenuEntry =
  | {
      type: 'item';
      /** Tells apart choices that share a label (two people with one name). */
      id?: string;
      label: string;
      /** A Lucide icon (16 px). */
      icon?: ReactNode;
      /** Shown as <Kbd> and exposed as aria-keyshortcuts; the binding itself lives in the registry. */
      shortcut?: Shortcut;
      disabled?: boolean;
      /** A digit that chooses it while its submenu is open (SPEC-022 §3.5 item 4). */
      quickKey?: string;
      /** The current value of a submenu of options: a check after the label. */
      checked?: boolean;
      onSelect: () => void;
    }
  | {
      type: 'checkbox';
      label: string;
      shortcut?: Shortcut;
      disabled?: boolean;
      checked: boolean;
      /** Toggling leaves the menu open (the Labels submenu). */
      keepOpen?: boolean;
      onCheckedChange: (checked: boolean) => void;
    }
  | {
      /** One choice from a few, like Theme ▸ Light / Dark / System (a radio group). */
      type: 'radio';
      /** Names the group for screen readers. */
      label: string;
      value: string;
      options: readonly { value: string; label: string; disabled?: boolean }[];
      onValueChange: (value: string) => void;
    }
  | {
      type: 'submenu';
      label: string;
      icon?: ReactNode;
      /** The key that changes the same property outside the menu. */
      shortcut?: Shortcut;
      disabled?: boolean;
      items: readonly MenuEntry[];
    }
  | { type: 'label'; label: string }
  | { type: 'separator' };

/** The Radix parts both menus share. Typed by what this file passes, so either namespace fits. */
type Parts = {
  Item: ComponentType<{
    className?: string;
    disabled?: boolean;
    textValue?: string;
    onSelect?: (event: Event) => void;
    'aria-keyshortcuts'?: string;
    'data-quick-key'?: string;
    children?: ReactNode;
  }>;
  CheckboxItem: ComponentType<{
    className?: string;
    disabled?: boolean;
    textValue?: string;
    checked?: boolean;
    onCheckedChange?: (checked: boolean) => void;
    onSelect?: (event: Event) => void;
    'aria-keyshortcuts'?: string;
    children?: ReactNode;
  }>;
  RadioGroup: ComponentType<{
    value?: string;
    onValueChange?: (value: string) => void;
    'aria-label'?: string;
    children?: ReactNode;
  }>;
  RadioItem: ComponentType<{
    className?: string;
    value: string;
    disabled?: boolean;
    textValue?: string;
    children?: ReactNode;
  }>;
  ItemIndicator: ComponentType<{ className?: string; children?: ReactNode }>;
  Label: ComponentType<{ className?: string; children?: ReactNode }>;
  Separator: ComponentType<{ className?: string }>;
  Sub: ComponentType<{ children?: ReactNode }>;
  SubTrigger: ComponentType<{
    className?: string;
    disabled?: boolean;
    textValue?: string;
    children?: ReactNode;
  }>;
  SubContent: ComponentType<{
    className?: string;
    /** Marks a PointMenu's submenu, which is drawn in a portal outside the menu's own content. */
    'data-point-menu'?: string;
    sideOffset?: number;
    collisionPadding?: number;
    onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
    children?: ReactNode;
  }>;
  Portal: ComponentType<{ children?: ReactNode }>;
};

const DROPDOWN_PARTS: Parts = RadixDropdownMenu;
const CONTEXT_PARTS: Parts = RadixContextMenu;

/** A digit chooses the open submenu's item that shows it. */
function chooseByNumber(event: KeyboardEvent<HTMLElement>): void {
  if (event.metaKey || event.ctrlKey || event.altKey || !/^[0-9]$/.test(event.key)) return;
  const item = event.currentTarget.querySelector<HTMLElement>(`[data-quick-key="${event.key}"]`);
  if (item === null) return;
  event.preventDefault();
  event.stopPropagation();
  item.click();
}

function Entries({
  parts,
  items,
  marker,
}: {
  parts: Parts;
  items: readonly MenuEntry[];
  /** The PointMenu's id, copied onto every submenu's content (`data-point-menu`). */
  marker?: string;
}) {
  const platform = usePlatform();
  const hint = (shortcut: Shortcut | undefined) =>
    shortcut === undefined ? undefined : ariaKeyShortcuts(shortcut, platform);
  const kbd = (shortcut: Shortcut | undefined) =>
    shortcut !== undefined && <Kbd keys={shortcut} className={styles.kbd} aria-hidden="true" />;

  return items.map((entry, index) => {
    switch (entry.type) {
      case 'item':
        return (
          <parts.Item
            key={`${index}-${entry.label}`}
            className={styles.item}
            disabled={entry.disabled}
            onSelect={entry.onSelect}
            // Type-ahead matches the label, not the visually hidden spoken shortcut.
            textValue={entry.label}
            aria-keyshortcuts={hint(entry.shortcut) ?? entry.quickKey}
            data-quick-key={entry.quickKey}
          >
            <span className={styles.icon} aria-hidden="true">
              {entry.icon}
            </span>
            <span className={styles.label}>{entry.label}</span>
            {entry.checked === true && (
              <>
                <Check className={styles.current} aria-hidden="true" />
                <VisuallyHidden>, current</VisuallyHidden>
              </>
            )}
            {kbd(entry.shortcut ?? entry.quickKey)}
          </parts.Item>
        );
      case 'checkbox':
        return (
          <parts.CheckboxItem
            key={`${index}-${entry.label}`}
            className={styles.item}
            disabled={entry.disabled}
            checked={entry.checked}
            onCheckedChange={entry.onCheckedChange}
            {...(entry.keepOpen === true
              ? {
                  onSelect: (event: Event) => {
                    event.preventDefault();
                  },
                }
              : {})}
            textValue={entry.label}
            aria-keyshortcuts={hint(entry.shortcut)}
          >
            {/* Always takes space, so the label does not shift when the item is toggled. */}
            <span className={styles.check} aria-hidden="true">
              <parts.ItemIndicator>
                <Check />
              </parts.ItemIndicator>
            </span>
            <span className={styles.label}>{entry.label}</span>
            {kbd(entry.shortcut)}
          </parts.CheckboxItem>
        );
      case 'radio':
        return (
          <parts.RadioGroup
            key={`${index}-${entry.label}`}
            value={entry.value}
            onValueChange={entry.onValueChange}
            aria-label={entry.label}
          >
            {entry.options.map((option) => (
              <parts.RadioItem
                key={option.value}
                className={styles.item}
                value={option.value}
                disabled={option.disabled}
                textValue={option.label}
              >
                {/* The same check as a checkbox item: menus mark the chosen option this way. */}
                <span className={styles.check} aria-hidden="true">
                  <parts.ItemIndicator>
                    <Check />
                  </parts.ItemIndicator>
                </span>
                <span className={styles.label}>{option.label}</span>
              </parts.RadioItem>
            ))}
          </parts.RadioGroup>
        );
      case 'submenu':
        return (
          <parts.Sub key={`${index}-${entry.label}`}>
            <parts.SubTrigger
              className={styles.item}
              disabled={entry.disabled}
              textValue={entry.label}
            >
              <span className={styles.icon} aria-hidden="true">
                {entry.icon}
              </span>
              <span className={styles.label}>{entry.label}</span>
              {kbd(entry.shortcut)}
              <ChevronRight className={styles.chevron} aria-hidden="true" />
            </parts.SubTrigger>
            <parts.Portal>
              <parts.SubContent
                className={styles.content}
                {...(marker === undefined ? {} : { 'data-point-menu': marker })}
                sideOffset={OVERLAY_SIDE_OFFSET}
                collisionPadding={OVERLAY_COLLISION_PADDING}
                onKeyDown={chooseByNumber}
              >
                <LayerMarker kind="menu" />
                <Entries parts={parts} items={entry.items} marker={marker} />
              </parts.SubContent>
            </parts.Portal>
          </parts.Sub>
        );
      case 'label':
        return (
          <parts.Label key={`${index}-${entry.label}`} className={styles.groupLabel}>
            {entry.label}
          </parts.Label>
        );
      case 'separator':
        return <parts.Separator key={`${index}-separator`} className={styles.separator} />;
    }
  });
}

export type MenuProps = {
  /** A single focusable element, usually an <IconButton> named "More actions". */
  trigger: ReactElement;
  items: readonly MenuEntry[];
  align?: 'start' | 'center' | 'end';
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
};

/**
 * design-system §5.2: items with icon, label, shortcut, submenu and checked state; arrow keys and
 * type-ahead. `→`/`←` open and close a submenu; `Esc` closes the whole menu (Radix, as on macOS).
 */
export function Menu({ trigger, items, align = 'start', ...root }: MenuProps) {
  const layer = useAnchoredLayer('menu');
  return (
    // Non-modal: a modal menu marks the page aria-hidden while its trigger stays focusable (axe
    // aria-hidden-focus). Unlike a modal menu, an outside click also reaches what was clicked, and
    // focus stays there.
    <RadixDropdownMenu.Root modal={false} {...root}>
      <RadixDropdownMenu.Trigger asChild>{trigger}</RadixDropdownMenu.Trigger>
      <RadixDropdownMenu.Portal>
        <RadixDropdownMenu.Content
          className={styles.content}
          align={align}
          sideOffset={OVERLAY_SIDE_OFFSET}
          collisionPadding={OVERLAY_COLLISION_PADDING}
          loop
          onCloseAutoFocus={layer.onCloseAutoFocus}
          onInteractOutside={layer.onInteractOutside}
        >
          {layer.marker}
          <Entries parts={DROPDOWN_PARTS} items={items} />
        </RadixDropdownMenu.Content>
      </RadixDropdownMenu.Portal>
    </RadixDropdownMenu.Root>
  );
}

export type ContextMenuProps = {
  /** The area that opens the menu on right-click (or the context-menu key). */
  children: ReactElement;
  /** Pass the same entries as the area's `⋯` <Menu>, which is how keyboard users reach them. */
  items: readonly MenuEntry[];
  onOpenChange?: (open: boolean) => void;
};

export function ContextMenu({ children, items, onOpenChange }: ContextMenuProps) {
  const layer = useAnchoredLayer('menu');
  return (
    <RadixContextMenu.Root modal={false} onOpenChange={onOpenChange}>
      <RadixContextMenu.Trigger asChild>{children}</RadixContextMenu.Trigger>
      <RadixContextMenu.Portal>
        <RadixContextMenu.Content
          className={styles.content}
          collisionPadding={OVERLAY_COLLISION_PADDING}
          loop
          onCloseAutoFocus={layer.onCloseAutoFocus}
          onInteractOutside={layer.onInteractOutside}
        >
          {layer.marker}
          <Entries parts={CONTEXT_PARTS} items={items} />
        </RadixContextMenu.Content>
      </RadixContextMenu.Portal>
    </RadixContextMenu.Root>
  );
}

export type PointMenuProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Viewport coordinates: the pointer, or the corner of the focused item. */
  anchor: { readonly x: number; readonly y: number };
  /** Names the menu for assistive technology (the target's name; also its first row). */
  label: string;
  items: readonly MenuEntry[];
  /** Focus the first item as it opens (a menu opened from the keyboard). */
  focusFirst?: boolean;
  /**
   * Names this menu in `data-point-menu` on its content and every submenu's content, so the host
   * can tell its own menu from another host's. Defaults to a generated id.
   */
  menuId?: string;
};

/**
 * One menu opened at a point, for a host that finds the item itself (the context target registry,
 * SPEC-022 §3.11): a controlled Radix menu anchored to a hidden zero-size trigger, built from the
 * same entries as <Menu> and <ContextMenu>. Items take no release until the pointer has gone down
 * inside the menu, so the release that ends the gesture that opened it (a mouse on macOS, where
 * `contextmenu` fires on press) never chooses an item.
 */
export function PointMenu({
  open,
  onOpenChange,
  anchor,
  label,
  items,
  focusFirst = false,
  menuId,
}: PointMenuProps) {
  const generated = useId();
  const marker = menuId ?? generated;
  const pressedInside = useRef(false);
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    pressedInside.current = false;
  }, [open]);
  // The content mounts after this component (Radix's Portal adds it in a second render), and
  // Radix's own focus scope focuses the content element when it mounts. Its Menu content calls
  // `onOpenAutoFocus` first (react-menu 2.2.1: `composeEventHandlers(onOpenAutoFocus, ...)`), and
  // skips its own focus if the event is prevented. DropdownMenu's public types drop the prop (it is a
  // private prop of Radix's menu content) and the package that declares it is not a dependency of
  // this one, so no type can name it: it is an untyped spread, and a renamed prop is caught by
  // test/point-menu.test.tsx and the story AtPointFromKeyboard. A pointer open leaves Radix's
  // default alone.
  const openFocus: Record<string, unknown> = {
    onOpenAutoFocus: (event: Event) => {
      if (!focusFirst) return;
      const first = content.current?.querySelector<HTMLElement>('[role^="menuitem"]');
      if (first === null || first === undefined) return;
      event.preventDefault();
      first.focus({ preventScroll: true });
    },
  };
  return (
    <RadixDropdownMenu.Root modal={false} open={open} onOpenChange={onOpenChange}>
      <RadixDropdownMenu.Trigger asChild>
        <button
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          aria-label={label}
          className={styles.anchor}
          style={{ left: anchor.x, top: anchor.y }}
        />
      </RadixDropdownMenu.Trigger>
      <RadixDropdownMenu.Portal>
        <RadixDropdownMenu.Content
          className={styles.content}
          ref={content}
          data-point-menu={marker}
          {...openFocus}
          align="start"
          side="bottom"
          sideOffset={OVERLAY_SIDE_OFFSET}
          collisionPadding={OVERLAY_COLLISION_PADDING}
          loop
          // The trigger is a hidden anchor: the host puts focus back itself (ContextMenuHost).
          onCloseAutoFocus={(event) => {
            event.preventDefault();
          }}
          onPointerDownCapture={() => {
            pressedInside.current = true;
          }}
          onPointerUpCapture={(event) => {
            if (!pressedInside.current) {
              event.stopPropagation();
              event.preventDefault();
            }
          }}
        >
          <LayerMarker kind="menu" />
          <Entries parts={DROPDOWN_PARTS} items={items} marker={marker} />
        </RadixDropdownMenu.Content>
      </RadixDropdownMenu.Portal>
    </RadixDropdownMenu.Root>
  );
}
