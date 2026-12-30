// The context target registry (SPEC-022 §3.11 "How a target is found", PLAN-022 S28): one entry
// per item type says how the element under the pointer becomes a target (an id) and which command
// context it maps to. Adding an item type is one `register` call (and `data-context-target`
// attributes on its elements); nothing else in the menu changes. This file is DOM logic only: the
// commands a menu lists come from the command sources (`context-menu-model.ts`), never from here.
import { isUiContext, type UiContext } from '@surface/operations';
import type { SyncStore } from '@surface/sync-client';
import type { MenuEntry } from '@surface/ui';
import type { ReactNode } from 'react';
import type { Command, CommandTarget } from './model.js';

/** The contexts an item can map to: every one but `global`, which has no item (§3.11). */
export type TargetContext = Exclude<UiContext, 'global'>;

/** A command target that is an item (never the global one). */
export type ItemTarget = Exclude<CommandTarget, { readonly kind: 'global' }>;

/** What an entry may read to describe a target: the replica, and nothing else. */
export type ContextTargetEnv = { readonly store: SyncStore | null };

/** What `describe` returns for a live target. */
export type DescribedTarget = {
  /** The menu header ("ENG-42", "Bugs this week"), read from the replica. */
  readonly label: string;
  /** The command context, when it is not the entry's first one (`issue` or `issues`). */
  readonly kind?: TargetContext;
  /** The ids the commands act on, when not just the element's own id (a selection). */
  readonly ids?: readonly string[];
};

export type Presentation = {
  /** The submenu trigger's short name (SPEC-022 §3.5 item 3: "Status ›"). */
  readonly label?: string;
  readonly icon?: ReactNode;
  /** A submenu the command sits in with others ("Copy ›"); `atEnd` puts it after the rest. */
  readonly group?: { readonly label: string; readonly icon?: ReactNode; readonly atEnd?: boolean };
  /** The picker's choices; the command is then a submenu. */
  readonly options?: readonly MenuEntry[];
};

export type ContextTargetType = {
  /** Unique name of the item type: "team", "comment". */
  readonly type: string;
  /** The menu holds only the commands `order` names; the rest stay in `Mod+K` (§3.11). */
  readonly only?: boolean;
  /**
   * The command contexts this item type may use, the first being the default. A type that returns
   * a `kind` outside this list from `describe` has no menu (the registry refuses an unknown or
   * `global` context at `register`, and again at every use).
   */
  readonly contexts: readonly [TargetContext, ...TargetContext[]];
  /** CSS selector of the type's elements. Default: `[data-context-target="<type>"]`. */
  readonly selector?: string;
  /** The item's id from its element. Default: the `data-context-id` attribute. */
  readonly idOf?: (element: Element) => string | null;
  /**
   * The live target for `id`, or `null` when the replica no longer holds it (a deleted item, a
   * private team the user left). Reads the store, so it is also the check that closes an open
   * menu (E32). It must not return a name or a count the user could not see elsewhere.
   */
  readonly describe: (id: string, env: ContextTargetEnv) => DescribedTarget | null;
  /** Command ids in the order SPEC-022 §3.11's table lists them; the rest follow, destructive last. */
  readonly order?: readonly string[];
  /**
   * How a command of this item is drawn: its submenu (a picker's options), icon or group. It
   * never adds a command; what the menu lists is what `Mod+K` lists for the context.
   */
  readonly present?: (
    command: Command,
    target: ItemTarget,
    env: ContextTargetEnv,
  ) => Presentation | undefined;
  /**
   * A link inside the item keeps the browser's own menu (open in a new tab, copy link). On unless
   * `false`. The item element itself never counts.
   */
  readonly keepLinkMenu?: boolean;
  /** The element that takes the roving focus on right-click. Default: the item, if focusable. */
  readonly focusTarget?: (element: HTMLElement) => HTMLElement | null;
  /** Where focus goes when the item vanished with its menu open. Default: the nearest list. */
  readonly focusFallback?: (element: HTMLElement) => HTMLElement | null;
};

export type LocatedTarget = { readonly entry: ContextTargetType; readonly element: Element };

const DEFAULT_ATTRIBUTE = 'data-context-target';
const ID_ATTRIBUTE = 'data-context-id';

/** Attributes for an item's element: `<div {...contextTargetProps('team', team.id)}>`. */
export function contextTargetProps(
  type: string,
  id: string,
): { 'data-context-target': string; 'data-context-id': string } {
  return { [DEFAULT_ATTRIBUTE]: type, [ID_ATTRIBUTE]: id };
}

const selectorOf = (entry: ContextTargetType): string =>
  entry.selector ?? `[${DEFAULT_ATTRIBUTE}="${entry.type}"]`;

const idFrom = (entry: ContextTargetType, element: Element): string | null =>
  entry.idOf === undefined ? element.getAttribute(ID_ATTRIBUTE) : entry.idOf(element);

export class ContextTargetRegistry {
  readonly #types = new Map<string, ContextTargetType>();

  /** Adds an item type; returns the function that removes it. Throws on a bad entry. */
  register(entry: ContextTargetType): () => void {
    if (entry.type === '') throw new Error('A context target needs a type name');
    if (this.#types.has(entry.type)) {
      throw new Error(`Context target "${entry.type}" is already registered`);
    }
    for (const context of entry.contexts as readonly UiContext[]) {
      // `global` has no item under the pointer: every command of it would match any target.
      if (!isUiContext(context) || context === 'global') {
        throw new Error(
          `Context target "${entry.type}" names "${String(context)}", which is not an item context (see UI_CONTEXTS)`,
        );
      }
    }
    try {
      document.createDocumentFragment().querySelector(selectorOf(entry));
    } catch {
      throw new Error(`Context target "${entry.type}" has an invalid selector`);
    }
    this.#types.set(entry.type, entry);
    return () => {
      if (this.#types.get(entry.type) === entry) this.#types.delete(entry.type);
    };
  }

  get(type: string): ContextTargetType | undefined {
    return this.#types.get(type);
  }

  types(): readonly ContextTargetType[] {
    return [...this.#types.values()];
  }

  /**
   * The nearest registered element at or above `origin`, found on the DOM tree (not React's, so
   * an item shown through a portal is found by where it is in the page). The nearest wins even
   * when an outer item would have commands: one target, one menu.
   */
  locate(origin: Element): LocatedTarget | null {
    for (let node: Element | null = origin; node !== null; node = node.parentElement) {
      for (const entry of this.#types.values()) {
        if (node.matches(selectorOf(entry))) return { entry, element: node };
      }
    }
    return null;
  }

  /** The element that shows the item now: a list that moved under a menu draws it anew. */
  find(type: string, id: string): Element | null {
    const entry = this.#types.get(type);
    if (entry === undefined) return null;
    for (const element of document.querySelectorAll(selectorOf(entry))) {
      if (idFrom(entry, element) === id) return element;
    }
    return null;
  }

  /** The id of a located element; `null` when it has none. */
  idOf(located: LocatedTarget): string | null {
    const id = idFrom(located.entry, located.element);
    return id === null || id === '' ? null : id;
  }
}

/** The app's registry. Item types register at import time of their feature (one call each). */
export const contextTargets = new ContextTargetRegistry();

/**
 * The command target for `id`, or null when the item has no live description or the entry
 * returned a context it did not declare (or `global`). The only place a target is made.
 */
export function describeTarget(
  entry: ContextTargetType,
  id: string,
  env: ContextTargetEnv,
): ItemTarget | null {
  let described: DescribedTarget | null;
  try {
    described = entry.describe(id, env);
  } catch {
    return null;
  }
  if (described === null || described.label === '') return null;
  const kind = described.kind ?? entry.contexts[0];
  if (!entry.contexts.includes(kind) || !isUiContext(kind)) return null;
  const ids = described.ids ?? [id];
  if (ids.length === 0) return null;
  return { kind, ids, label: described.label };
}

// --- The event -------------------------------------------------------------------------------

/** The element an event came from; a text node reports its parent. */
export function eventElement(target: EventTarget | null): Element | null {
  if (target instanceof Element) return target;
  if (target instanceof Node) return target.parentElement;
  return null;
}

const TEXT_INPUT =
  'input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"])' +
  ':not([type="reset"]):not([type="range"]):not([type="color"]):not([type="file"]):not([type="image"])';

/** Anything the user can type in: the browser's menu (spelling, paste) always wins there (§3.11 rule 2). */
const EDITABLE = [
  TEXT_INPUT,
  'textarea',
  'select',
  '[contenteditable]:not([contenteditable="false"])',
  '[role="textbox"]',
  '[role="searchbox"]',
  '.ProseMirror',
].join(',');

export function isEditable(element: Element): boolean {
  return (
    element.closest(EDITABLE) !== null ||
    (element instanceof HTMLElement && element.isContentEditable === true)
  );
}

/** Behind a modal layer (Radix hides the rest of the page), nothing of the page opens a menu. */
const HIDDEN_FROM_USER = '[inert], [aria-hidden="true"]';

/** Marks the open menu's content, so a right-click on it is not a right-click on the page. */
export const MENU_CONTENT_ATTRIBUTE = 'data-point-menu';

/** True when a link sits between `origin` and `item`, not counting `item` itself. */
function linkInside(origin: Element, item: Element): boolean {
  for (
    let node: Element | null = origin;
    node !== null && node !== item;
    node = node.parentElement
  ) {
    if (node.matches('a[href]')) return true;
  }
  return false;
}

/**
 * Where the browser's own menu wins inside an item (SPEC-022 §3.11): `Shift` held, a link, an
 * image, or selected text under the pointer.
 */
function browserMenuWins(
  event: MouseEvent,
  origin: Element,
  located: LocatedTarget,
  selectedBefore: boolean | undefined,
): boolean {
  if (event.shiftKey) return true;
  const { entry, element } = located;
  if (entry.keepLinkMenu !== false && linkInside(origin, element)) return true;
  const image = origin.closest('img');
  if (image !== null && image !== element && element.contains(image)) return true;
  return selectedBefore ?? hasSelectionAt(origin);
}

/** Selected text under `origin`. */
export function hasSelectionAt(origin: Element): boolean {
  const selection = origin.ownerDocument.getSelection();
  return (
    selection !== null &&
    !selection.isCollapsed &&
    selection.toString() !== '' &&
    selection.containsNode(origin, true)
  );
}

export type Point = { readonly x: number; readonly y: number };

/**
 * Whether the browser made this `contextmenu` from the keyboard (the Menu key, `Shift+F10`).
 * Browsers differ: some report (0, 0), some report no finite position, Firefox says so
 * (`mozInputSource` 6), and some give a point that is not on the element the event names. The
 * keyboard is a `contextmenu` event like any other (SPEC-022 §3.5 item 1), never a Surface key.
 */
export function isKeyboardContextMenu(event: MouseEvent, origin: Element): boolean {
  const { clientX: x, clientY: y } = event;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return true;
  if (x === 0 && y === 0) return true;
  if ((event as MouseEvent & { mozInputSource?: number }).mozInputSource === 6) return true;
  const rect = origin.getBoundingClientRect();
  const hasArea = rect.width > 0 || rect.height > 0;
  return hasArea && (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom);
}

/** Under the item (its bottom-left corner), kept on screen: where a keyboard menu opens. */
export function anchorAtItem(element: Element): Point {
  const rect = element.getBoundingClientRect();
  return { x: Math.max(0, rect.left), y: Math.max(0, rect.bottom) };
}

/** Where to open the menu of a `contextmenu` event a button sent (the bulk bar's More). */
const anchors = new WeakMap<Event, Point>();

/** Opens `element`'s menu at `point`, as a right-click there would. */
export function openContextMenuAt(element: Element, point: Point): void {
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
  anchors.set(event, point);
  element.dispatchEvent(event);
}

/** What `handleContextMenu` asks the host to open. */
export type OpenRequest = {
  readonly type: string;
  readonly id: string;
  readonly target: ItemTarget;
  readonly anchor: Point;
  readonly keyboard: boolean;
  /** The item's element at the time of the event. Never used to find the target again. */
  readonly element: Element;
};

export type ContextMenuDeps = {
  readonly registry: ContextTargetRegistry;
  readonly env: ContextTargetEnv;
  /** Whether the menu for `target` would have at least one command. */
  readonly hasCommands: (target: ItemTarget, entry: ContextTargetType) => boolean;
  /**
   * Last check before `preventDefault`: the host moves focus to the item and says whether it
   * really took it. An app command (`issue:rename`) acts on the focused item, so a menu for an
   * item that cannot take focus could run it on another item. False leaves the browser's menu.
   */
  readonly claim: (request: OpenRequest, entry: ContextTargetType) => boolean;
  /**
   * Whether text under `origin` was selected before this gesture's press. macOS selects the word
   * under a right-click before `contextmenu`, which must not hand the menu to the browser.
   * Undefined when no press was seen: the selection now is then the one to read.
   */
  readonly selectedBefore?: (origin: Element) => boolean | undefined;
};

/**
 * The one decision: open a Surface menu for this `contextmenu` event, or leave it to the browser.
 * `event.preventDefault()` is called only when it returns a request. Every other path (no
 * registered item, an editable element, no available command, an item the replica no longer
 * holds, an event someone else already handled) returns null without touching the event, so the
 * browser's own menu opens (SPEC-022 §3.11 rule 2, E34, E35, E37).
 */
export function handleContextMenu(event: MouseEvent, deps: ContextMenuDeps): OpenRequest | null {
  // Another handler (Radix's row menu in IssueList until S29) owns this gesture.
  if (event.defaultPrevented) return null;
  const origin = eventElement(event.target);
  // Removed while the event was being handled: nothing to anchor to, so the browser decides.
  if (origin === null || !origin.isConnected) return null;
  if (isEditable(origin)) return null;
  const located = deps.registry.locate(origin);
  if (located === null) return null;
  const { entry, element } = located;
  // Behind a modal, from the item up: an `aria-hidden` icon inside the row must not count.
  if (element.closest(HIDDEN_FROM_USER) !== null) return null;
  const keyboard = isKeyboardContextMenu(event, origin);
  // A keyboard menu has no pointer to be over a link or an image.
  if (!keyboard && browserMenuWins(event, origin, located, deps.selectedBefore?.(origin))) {
    return null;
  }
  const id = deps.registry.idOf(located);
  if (id === null) return null;
  const target = describeTarget(entry, id, deps.env);
  if (target === null) return null;
  let any: boolean;
  try {
    any = deps.hasCommands(target, entry);
  } catch {
    any = false;
  }
  if (!any) return null;
  const request: OpenRequest = {
    type: entry.type,
    id,
    target,
    keyboard,
    anchor:
      anchors.get(event) ??
      (keyboard ? anchorAtItem(element) : { x: event.clientX, y: event.clientY }),
    element,
  };
  // The host may refuse (focus could not move to the item): the browser's menu then opens.
  let claimed: boolean;
  try {
    claimed = deps.claim(request, entry);
  } catch {
    claimed = false;
  }
  if (!claimed) return null;
  event.preventDefault();
  return request;
}

/** The focusable element for a right-click on `element`: the entry's choice, else itself. */
export function focusTargetOf(entry: ContextTargetType, element: Element): HTMLElement | null {
  if (!(element instanceof HTMLElement)) return null;
  const chosen = entry.focusTarget === undefined ? element : entry.focusTarget(element);
  if (chosen === null) return null;
  return chosen.hasAttribute('tabindex') || chosen.tabIndex >= 0 ? chosen : null;
}
