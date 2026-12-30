// The real list with the real command menu and context menu over it, and helpers that right-click
// an element and choose an item as a user does. Not a test file.
import { act, type ReactNode } from 'react';
import { CommandMenuProvider } from '../src/command-menu/CommandMenuProvider.js';
import { mountLists, type IssueApp, type Mounted } from './issue-list-harness.js';

export async function mountWithMenu(
  app: IssueApp,
  path: string,
  /** More elements or hosts beside the page. */
  beside?: ReactNode,
  teams: readonly { id: string; key: string; name: string }[] = [],
): Promise<Mounted> {
  return mountLists(
    app,
    path,
    <CommandMenuProvider
      actor={app.actor}
      store={app.store}
      teams={() => teams}
      navigate={() => undefined}
    >
      {beside ?? null}
    </CommandMenuProvider>,
  );
}

export async function settle(change: () => unknown = () => undefined): Promise<void> {
  await act(async () => {
    change();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

export async function rightClick(element: Element): Promise<void> {
  await settle(() => {
    element.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 9, clientY: 9 }),
    );
  });
}

export const menus = () => [...document.querySelectorAll<HTMLElement>('[role="menu"]')];

const ITEMS = '[role="menuitem"], [role="menuitemcheckbox"]';

/** Every item of the open menus named `label` (a key hint after the name is allowed). */
export function menuItems(label: string): HTMLElement[] {
  return menus()
    .flatMap((menu) => [...menu.querySelectorAll<HTMLElement>(ITEMS)])
    .filter((item) => item.querySelector('[class*="label"]')?.textContent === label);
}

export async function choose(label: string, index = 0): Promise<void> {
  const item = menuItems(label)[index];
  if (item === undefined) {
    const seen = menus().map((menu) => menu.textContent);
    throw new Error(`No menu item "${label}" in ${JSON.stringify(seen)}`);
  }
  await settle(() => {
    item.focus();
    item.click();
  });
}
