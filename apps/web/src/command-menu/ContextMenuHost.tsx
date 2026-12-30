// Renders a command source as a context menu (SPEC-022 §3.11, PLAN-022 S28). One host, mounted
// once by the command menu provider, listens for `contextmenu` on the document (the browser's one
// event for a right-click, a long press, the Menu key and `Shift+F10`), finds the item through the
// context target registry, and opens a menu of that item's commands. It owns no commands: the list
// comes from `contextMenuCommands`, and a choice runs through the same `execute` as `Mod+K`.
import { PointMenu, toast, type MenuEntry } from '@surface/ui';
import type { SyncStore } from '@surface/sync-client';
import {
  use,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { TargetContext, type TargetHandle } from './context.js';
import { COMMAND_ERROR, runSafely } from './command-run.js';
import {
  countCommands,
  optionsOf,
  contextMenuCommands,
  sameMenu,
  toMenuEntries,
  type ContextMenuCommands,
} from './context-menu-model.js';
import { withTarget } from '../features/context-menu/command-target.js';
import {
  MENU_CONTENT_ATTRIBUTE,
  contextTargets,
  describeTarget,
  eventElement,
  focusTargetOf,
  hasSelectionAt,
  handleContextMenu,
  type ContextTargetRegistry,
  type OpenRequest,
} from './context-targets.js';
import type { Command, CommandContext, CommandSource, CommandTarget } from './model.js';
import { isOffered } from './ranking.js';
import { track, useReactive } from './reactive.js';
import { execute, type Row } from './state.js';

export type ContextMenuHostProps = {
  /** The command menu's sources. The menu keeps only commands that act on the target itself. */
  sources: readonly CommandSource[];
  context: (target: CommandTarget) => CommandContext;
  store: SyncStore | null;
  /** A command that opens a page (a picker) opens the command menu on it, for this target. */
  onOpenPage: (command: Command, target: CommandTarget) => void;
  /** The registry to read; the app's own by default. */
  targets?: ContextTargetRegistry;
};

/** What stays of an open menu: ids and elements only, never a name (the name is read live). */
export type OpenMenu = {
  readonly key: number;
  /** Without `target`: its label is a name, and the live one is read from the replica each time. */
  readonly request: Omit<OpenRequest, 'target'>;
  /** What had the roving focus: where focus returns on close. */
  readonly origin: HTMLElement | null;
  /** Where focus goes when the item is gone: its list, found when the menu opened. */
  readonly fallback: HTMLElement | null;
};

type Live = {
  readonly target: CommandTarget;
  readonly header: string;
  readonly commands: ContextMenuCommands;
  readonly ctx: CommandContext;
  /** The submenus' choices, drawn with the commands. */
  readonly drawn: readonly MenuEntry[];
};

/** What a menu shows: everything but the handlers and icons. */
const shown = (entries: readonly MenuEntry[]): string =>
  JSON.stringify(entries, (key, value: unknown) => (key === 'icon' ? undefined : value));

const sameLive = (a: Live | null, b: Live | null): boolean =>
  a === b || (a !== null && b !== null && sameMenu(a, b) && shown(a.drawn) === shown(b.drawn));

/** Item types whose component sets the command target itself. */
const OWN_TARGET: ReadonlySet<string> = new Set(['issue', 'comment', 'attachment']);

/** Events one host has taken, so a second mounted host (or a repeat) never opens a second menu. */
const taken = new WeakSet<Event>();

/**
 * Menus already closed, with what closing them answered: a choice closes the menu and Radix then
 * reports it closed again (and E32 can race both), and closing twice must not move focus twice,
 * for example back off an input a command just focused.
 */
const closedMenus = new WeakMap<OpenMenu, boolean>();

/**
 * Per host (by `menuId`): where focus goes if a gone-target close leaves it on `<body>`. Only the
 * list element, never the menu, its request, its element or its origin (rows with a private name).
 * Set by `closeMenu`; deleted by the commit check once used, when another menu opens, and when the
 * host unmounts. Module state and not React state: setting it must not render, and a ref read in a
 * callback that reaches render is a lint error.
 */
const repairs = new Map<string, HTMLElement | null>();

const LIST_ROLES =
  '[role="treegrid"], [role="grid"], [role="listbox"], [role="list"], [role="tree"], nav';

/**
 * Whether focus is ours to move: nothing focused, or inside the menu we are closing, or (only when
 * the item is gone) on the item itself or inside it, since that element leaves the page with it.
 */
function focusIsFree(menuId: string, goneItem: HTMLElement | null): boolean {
  const active = document.activeElement;
  return (
    active === null ||
    active === document.body ||
    inMenu(active, menuId) ||
    (goneItem !== null && goneItem.contains(active))
  );
}

/** The first of the list, else `<main>`, that is in the page and takes focus. */
function focusFallback(list: HTMLElement | null): boolean {
  for (const candidate of [list, document.getElementById('main')]) {
    if (candidate === null || !candidate.isConnected) continue;
    candidate.focus({ preventScroll: true });
    if (document.activeElement === candidate) return true;
  }
  return false;
}

/**
 * Whether an element is in the menu this host opened: its content or any submenu's, which Radix
 * draws in a portal outside it (PointMenu marks both with the same `data-point-menu`).
 */
function inMenu(element: Element, menuId: string): boolean {
  return element.closest(`[${MENU_CONTENT_ATTRIBUTE}="${CSS.escape(menuId)}"]`) !== null;
}

/**
 * Puts focus back after the menu closes (§3.11 rule 1; E32). To the item the menu was for, if
 * the same item is still there (a virtual list may reuse the element for another issue: the id is
 * checked, not the element); else to its list, else to `<main>`. Never leaves it on `<body>`.
 * Returns true only when focus is on the same item again: a command that acts on the focused item
 * (`issue:rename`) may run only then.
 *
 * `gone`: the replica no longer holds the item (E32). Its element may still be in the page for
 * now, because the list that draws it re-renders in a later commit than this subscription; focus
 * put on it would be lost to `<body>` when that commit removes it. So focus goes to the list or
 * `<main>`, which stay.
 */
export function returnFocus(
  open: OpenMenu,
  targets: ContextTargetRegistry,
  menuId: string,
  gone = false,
): boolean {
  const { origin } = open;
  const sameItem =
    !gone &&
    origin !== null &&
    origin.isConnected &&
    (() => {
      const located = targets.locate(origin);
      return (
        located !== null &&
        located.entry.type === open.request.type &&
        targets.idOf(located) === open.request.id
      );
    })();
  if (!focusIsFree(menuId, gone ? origin : null)) {
    return sameItem && document.activeElement === origin;
  }
  if (sameItem) {
    origin.focus({ preventScroll: true });
    if (document.activeElement === origin) return true;
  }
  focusFallback(open.fallback);
  return false;
}

const NOT_OFFERED = 'That action is no longer available for this item.';
const OFF_SCREEN = 'This item is no longer in view. Scroll to it and try again.';
/**
 * Commands that act on the target's id (`withTarget`), so they may run while its item is off
 * screen. Anything else, a move included, acts on the focused item and may not.
 */
const BY_ID =
  /^(?!issue:move-)(op|prop|issue|comment|attachment|reaction|favorite|team|teamTab|view|label|member|draft|status|group):/;

/** Whether `element` still shows the menu's item. */
function shows(
  targets: ContextTargetRegistry,
  element: HTMLElement | null,
  request: OpenMenu['request'],
): boolean {
  const located = element?.isConnected === true ? targets.locate(element) : null;
  return (
    located !== null && located.entry.type === request.type && targets.idOf(located) === request.id
  );
}

function focusAgain(targets: ContextTargetRegistry, request: OpenMenu['request']): boolean {
  const entry = targets.get(request.type);
  const element = targets.find(request.type, request.id);
  const focus = entry === undefined || element === null ? null : focusTargetOf(entry, element);
  if (focus === null) return false;
  focus.focus({ preventScroll: true });
  return document.activeElement === focus;
}

export function ContextMenuHost({
  sources,
  context,
  store,
  onOpenPage,
  targets = contextTargets,
}: ContextMenuHostProps) {
  const [open, setOpen] = useState<OpenMenu | null>(null);
  const counter = useRef(0);
  const menuId = useId();
  const env = useMemo(() => ({ store }), [store]);
  const latest = useRef({ sources, context });
  useEffect(() => {
    latest.current = { sources, context };
  });

  // A focused row (draft, status, member, …) is the command target, so `Mod+K` lists what its
  // menu lists (AC-31). Issues, comments and attachments set their own.
  const targetStore = use(TargetContext);
  useEffect(() => {
    if (targetStore === null) return undefined;
    let handle: TargetHandle | null = null;
    const onFocusIn = (event: FocusEvent) => {
      const element = eventElement(event.target);
      if (element === null) return;
      // The command menu, a menu or a dialog opened for the row: it stays the target.
      if (element.closest('[role="dialog"], [role="menu"]') !== null) return;
      const located = targets.locate(element);
      const id =
        located === null || OWN_TARGET.has(located.entry.type) ? null : targets.idOf(located);
      const target =
        located === null || id === null ? null : describeTarget(located.entry, id, env);
      if (target === null) {
        handle?.remove();
        handle = null;
      } else if (handle === null) handle = targetStore.push(target, 'focus');
      else handle.update(target);
    };
    // A followed link (a sidebar favorite, a team tab) keeps focus, but the user is now on the
    // page it opened: `Mod+K` is for what that page shows, not for the link.
    const onClick = (event: MouseEvent) => {
      if (eventElement(event.target)?.closest('a[href]') == null) return;
      handle?.remove();
      handle = null;
    };
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('click', onClick);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('click', onClick);
      handle?.remove();
    };
  }, [targetStore, targets, env]);

  /** The menu's live state: the target as the replica holds it now, and its commands now. */
  const read = useCallback(
    (request: Omit<OpenRequest, 'target'>): Live | null => {
      const entry = targets.get(request.type);
      if (entry === undefined) return null;
      const target = describeTarget(entry, request.id, env);
      if (target === null) return null;
      // A source or `context()` that throws means no menu, never a broken page.
      try {
        const ctx = context(target);
        const commands = contextMenuCommands(sources, ctx, entry.order, entry.only);
        if (countCommands(commands) === 0) return null;
        const drawn = toMenuEntries(
          target.label,
          commands,
          () => undefined,
          (command) => entry.present?.(command, target, env),
          ctx,
        );
        return { target, header: target.label, commands, ctx, drawn };
      } catch {
        return null;
      }
    },
    [targets, env, sources, context],
  );
  const compute = useCallback(() => (open === null ? null : read(open.request)), [open, read]);
  // Recomputed when the replica changes: a removed target, a role change, a renamed item.
  const live = useReactive(compute, sameLive);

  const targetPresent = useCallback(
    (request: Omit<OpenRequest, 'target'>): boolean => {
      const entry = targets.get(request.type);
      return entry !== undefined && describeTarget(entry, request.id, env) !== null;
    },
    [targets, env],
  );

  const closeMenu = useCallback(
    (current: OpenMenu): boolean => {
      const done = closedMenus.get(current);
      if (done !== undefined) return done;
      setOpen((now) => (now === current ? null : now));
      // Whatever closed it (Esc, a choice, the replica), a gone item never gets focus back.
      const gone = !targetPresent(current.request);
      const onItem = returnFocus(current, targets, menuId, gone);
      if (gone) repairs.set(menuId, current.fallback);
      closedMenus.set(current, onItem);
      return onItem;
    },
    [targets, menuId, targetPresent],
  );

  // E32, second half: the list may drop its row, or the whole list, in a commit after focus already
  // moved. The sync commit of the replica change comes first, with this menu still in state, so the
  // check waits for the commit that unmounts it (`open === null`). If focus is then on `<body>`,
  // it goes to the list if it is still there, else `<main>`. Used once, then cleared: nothing of
  // the old menu is read by a later close. No state is set, so it cannot loop; running twice
  // (Strict Mode) finds it cleared.
  useEffect(
    () => () => {
      repairs.delete(menuId);
    },
    [menuId],
  );

  useLayoutEffect(() => {
    if (open !== null || !repairs.has(menuId)) return;
    const list = repairs.get(menuId) ?? null;
    repairs.delete(menuId);
    const active = document.activeElement;
    if (active === null || active === document.body) focusFallback(list);
  });

  // E32: the target left the replica (or no command is left): drop the menu and move focus. A
  // subscription, not an effect that sets state: it also fires at once if the target is already
  // gone when it subscribes (it assumes "present", and `track` reports the difference).
  useEffect(() => {
    if (open === null) return undefined;
    return track(
      () => read(open.request) !== null,
      true,
      Object.is,
      () => {
        closeMenu(open);
      },
    );
  }, [open, read, closeMenu]);

  useEffect(() => {
    let pressed: { readonly origin: Element; readonly selected: boolean } | undefined;
    const onContextMenu = (event: MouseEvent) => {
      if (taken.has(event)) return;
      const origin = eventElement(event.target);
      // A right-click on our own menu is not one on the page; the browser's menu over ours would be
      // worse than nothing.
      if (origin !== null && inMenu(origin, menuId)) {
        event.preventDefault();
        return;
      }
      let claimedFocus: { origin: HTMLElement; fallback: HTMLElement | null } | null = null;
      const request = handleContextMenu(event, {
        registry: targets,
        env,
        hasCommands: (target, entry) => {
          try {
            return (
              countCommands(
                contextMenuCommands(
                  latest.current.sources,
                  latest.current.context(target),
                  entry.order,
                  entry.only,
                ),
              ) > 0
            );
          } catch {
            return false;
          }
        },
        selectedBefore: (origin) => (pressed?.origin === origin ? pressed.selected : undefined),
        // App commands (`issue:rename`) act on the focused item, not on the menu's target: the
        // menu opens only when focus really moved to the item (right-click moves the roving
        // focus, §3.11 rule 1). If it did not, the browser's menu opens and focus stays put.
        claim: (candidate, entry) => {
          const focus = focusTargetOf(entry, candidate.element);
          if (focus === null) return false;
          const previous =
            document.activeElement instanceof HTMLElement ? document.activeElement : null;
          focus.focus({ preventScroll: true });
          if (document.activeElement !== focus) {
            if (previous !== null && previous !== document.activeElement) {
              previous.focus({ preventScroll: true });
            }
            return false;
          }
          const container =
            candidate.element instanceof HTMLElement
              ? (entry.focusFallback?.(candidate.element) ??
                candidate.element.parentElement?.closest<HTMLElement>(LIST_ROLES) ??
                null)
              : null;
          claimedFocus = { origin: focus, fallback: container };
          return true;
        },
      });
      pressed = undefined;
      if (request === null || claimedFocus === null) return;
      taken.add(event);
      const claimed: { origin: HTMLElement; fallback: HTMLElement | null } = claimedFocus;
      repairs.delete(menuId);
      setOpen({
        key: ++counter.current,
        request: {
          type: request.type,
          id: request.id,
          anchor: request.anchor,
          keyboard: request.keyboard,
          element: request.element,
        },
        origin: claimed.origin,
        fallback: claimed.fallback,
      });
    };
    // `Shift+F10` and the Menu key where the browser makes no `contextmenu` for them (macOS). Where
    // it does, preventing the keydown stops the second event.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (!(event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) return;
      const focused = document.activeElement;
      if (focused === null || targets.locate(focused) === null) return;
      const synthetic = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      focused.dispatchEvent(synthetic);
      if (synthetic.defaultPrevented) event.preventDefault();
    };
    // The selection as it was before the press that opens a menu (see `selectedBefore`).
    const onMouseDown = (event: MouseEvent) => {
      if (event.button !== 2 && !event.ctrlKey) return;
      const origin = eventElement(event.target);
      pressed = origin === null ? undefined : { origin, selected: hasSelectionAt(origin) };
    };
    document.addEventListener('mousedown', onMouseDown, true);
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('contextmenu', onContextMenu);
    return () => {
      document.removeEventListener('mousedown', onMouseDown, true);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('contextmenu', onContextMenu);
    };
  }, [targets, env, menuId]);

  const choose = useCallback(
    (command: Command) => {
      if (open === null) return;
      // Read again now: the target may have gone, or the command stopped being offered, since the
      // menu was drawn. The id of the target is what is used, never a row or an element.
      const fresh = read(open.request);
      // Focus goes back first. A list that moved under the menu draws the item anew: that is
      // the element to focus. Focus the user put elsewhere is left where it is.
      const moved = !shows(targets, open.origin, open.request);
      let onItem = closeMenu(open);
      if (fresh === null) return;
      if (!onItem && moved) onItem = focusAgain(targets, open.request);
      const again = [...fresh.commands.regular, ...fresh.commands.destructive].find(
        (candidate) => candidate.id === command.id,
      );
      if (again === undefined || !isOffered(again, fresh.ctx)) {
        toast({ message: NOT_OFFERED });
        return;
      }
      if (!onItem && !BY_ID.test(again.id)) {
        toast({ message: OFF_SCREEN });
        return;
      }
      const row: Row = {
        kind: 'command',
        id: again.id,
        entry: { command: again, section: again.section, score: 0, indices: [] },
      };
      const execution = execute(row, false, fresh.ctx);
      if (execution.kind === 'push') onOpenPage(again, fresh.target);
      else if (execution.kind === 'run') runSafely(execution.effect);
      else if (execution.kind === 'failed') toast({ tone: 'danger', message: COMMAND_ERROR });
    },
    [open, read, closeMenu, onOpenPage, targets],
  );

  const presentIn = (current: OpenMenu, target: CommandTarget) => (command: Command) =>
    target.kind === 'global'
      ? undefined
      : targets.get(current.request.type)?.present?.(command, target, env);

  /**
   * A choice in a submenu: the menu closes and focus returns first, then the choice runs, found
   * again in the item as it is now (so a picker or dialog it opens keeps focus).
   */
  const bindOptions =
    (current: OpenMenu) =>
    (command: Command, options: readonly MenuEntry[]): MenuEntry[] =>
      options.map((option): MenuEntry => {
        if (option.type !== 'item') return option;
        return {
          ...option,
          onSelect: () => {
            const fresh = read(current.request);
            closeMenu(current);
            if (fresh === null) return;
            const again = [...fresh.commands.regular, ...fresh.commands.destructive].find(
              (candidate) => candidate.id === command.id,
            );
            // The permission or the lifecycle may have changed since the submenu was drawn.
            if (again === undefined || !isOffered(again, fresh.ctx)) return;
            withTarget(fresh.target, () => {
              const found = optionsOf(
                again,
                presentIn(current, fresh.target)(again),
                fresh.ctx,
              )?.find(
                (entry) =>
                  entry.type === 'item' &&
                  // By id: two people can have the same name.
                  (option.id === undefined ? entry.label === option.label : entry.id === option.id),
              );
              if (found?.type === 'item') found.onSelect();
            });
          },
        };
      });

  if (open === null || live === null) return null;
  return (
    <PointMenu
      key={open.key}
      open
      menuId={menuId}
      anchor={open.request.anchor}
      label={live.header}
      items={toMenuEntries(
        live.header,
        live.commands,
        choose,
        presentIn(open, live.target),
        live.ctx,
        bindOptions(open),
      )}
      focusFirst={open.request.keyboard}
      onOpenChange={(next) => {
        if (!next) closeMenu(open);
      }}
    />
  );
}
