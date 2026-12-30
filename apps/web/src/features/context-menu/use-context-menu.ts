// A row's right-click menu (SPEC-022 §3.11): the same entries as its `⋯` button, registered with
// the context target registry. `useContextMenu('comment', label, entries)` returns the attributes
// for the row's focusable element; a row with no entries keeps the browser's menu.
import type { MenuEntry } from '@surface/ui';
import { useEffect, useId, useLayoutEffect, type ReactNode } from 'react';
import {
  contextTargetProps,
  contextTargets,
  type TargetContext,
} from '../../command-menu/context-targets.js';

type Item = { readonly label: string; readonly entries: readonly MenuEntry[] };

const items = new Map<string, Item>();

const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]';

/** Registers the item type once, on first use. */
export function ensureContextMenuType(type: TargetContext): void {
  if (contextTargets.get(type) !== undefined) return;
  contextTargets.register({
    type,
    contexts: [type],
    // Favorite and member rows are one link or cell as a whole, so their menu is the item's.
    keepLinkMenu: type !== 'favorite' && type !== 'member',
    describe: (id) => {
      const item = items.get(id);
      return item === undefined || item.entries.length === 0 ? null : { label: item.label };
    },
    menu: (target) => items.get(target.ids[0] ?? '')?.entries ?? [],
    focusTarget: (element) =>
      element.matches(FOCUSABLE) ? element : element.querySelector<HTMLElement>(FOCUSABLE),
  });
}

/** For a component that draws many items: the attributes for the one with this `key`. */
export function setContextMenu(
  type: TargetContext,
  key: string,
  label: string,
  entries: readonly MenuEntry[],
) {
  ensureContextMenuType(type);
  items.set(key, { label, entries });
  return contextTargetProps(type, key);
}

export function useContextMenu(
  type: TargetContext,
  label: string,
  entries: readonly MenuEntry[],
  /** A row id, so the same data renders the same markup; a generated one otherwise. */
  key?: string,
) {
  const generated = useId();
  const id = key ?? generated;
  // Before paint, so a right-click never finds a row without its entries.
  useLayoutEffect(() => {
    ensureContextMenuType(type);
    items.set(id, { label, entries });
  });
  useEffect(
    () => () => {
      items.delete(id);
    },
    [id],
  );
  return contextTargetProps(type, id);
}

/** For rows drawn in a `map`: `children` gets the attributes of the row's element. */
export function ContextMenuItem({
  type,
  label,
  entries,
  id,
  children,
}: {
  id?: string;
  type: TargetContext;
  label: string;
  entries: readonly MenuEntry[];
  children: (attributes: ReturnType<typeof useContextMenu>) => ReactNode;
}): ReactNode {
  return children(useContextMenu(type, label, entries, id));
}
