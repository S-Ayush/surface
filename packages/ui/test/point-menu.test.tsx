/**
 * @vitest-environment jsdom
 */
// PLAN-022 S28: PointMenu, the menu the context target registry opens (SPEC-022 §3.11).
// Written, not run (tests are paused, 2026-11-30). These pin the two Radix behaviours it leans on:
// the first item takes focus after a keyboard open (Radix's `onOpenAutoFocus`, which DropdownMenu's
// types leave out, so a renamed prop would only show here), and a submenu's content, drawn in a
// portal outside the menu, carries the same `data-point-menu` marker as the menu.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PointMenu, type MenuEntry } from '../src/components/Menu/Menu.js';
import { OverlayProvider } from '../src/overlays/OverlayProvider.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class NoResize {
  observe() {}
  unobserve() {}
  disconnect() {}
}
beforeAll(() => {
  globalThis.ResizeObserver ??= NoResize;
});

let root: Root | undefined;
let host: HTMLElement | undefined;
afterEach(async () => {
  await act(async () => {
    root?.unmount();
    await Promise.resolve();
  });
  host?.remove();
  root = undefined;
  host = undefined;
});

const ITEMS: MenuEntry[] = [
  { type: 'label', label: 'ENG-42' },
  { type: 'item', label: 'Assign to me', shortcut: 'I', onSelect: () => undefined },
  {
    type: 'submenu',
    label: 'Copy',
    items: [{ type: 'item', label: 'Copy ID', onSelect: () => undefined }],
  },
];

async function mount(focusFirst: boolean) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(
      <OverlayProvider>
        <PointMenu
          open
          onOpenChange={() => undefined}
          anchor={{ x: 10, y: 10 }}
          label="ENG-42"
          items={ITEMS}
          focusFirst={focusFirst}
        />
      </OverlayProvider>,
    );
    await Promise.resolve();
  });
}

describe('PointMenu', () => {
  it('focuses the first item when opened from the keyboard', async () => {
    await mount(true);
    const first = document.querySelector('[role="menuitem"]');
    expect(first?.textContent).toContain('Assign to me');
    expect(document.activeElement).toBe(first);
  });

  it('leaves Radix’s own focus alone when opened by the pointer', async () => {
    await mount(false);
    expect(document.activeElement).not.toBe(document.querySelector('[role="menuitem"]'));
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
  });

  it('names the menu after its header', async () => {
    await mount(false);
    expect(document.querySelector('[role="menu"]')?.getAttribute('aria-labelledby')).not.toBeNull();
    expect(document.querySelector('button[aria-label="ENG-42"]')).not.toBeNull();
  });

  it('marks the submenu’s content like the menu, though it is drawn outside it', async () => {
    await mount(true);
    const menu = document.querySelector<HTMLElement>('[role="menu"]');
    const marker = menu?.getAttribute('data-point-menu');
    expect(marker).toBeTruthy();
    const trigger = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) =>
      (el.textContent ?? '').includes('Copy'),
    );
    trigger?.focus();
    await act(async () => {
      trigger?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }),
      );
      await Promise.resolve();
    });
    const menus = document.querySelectorAll<HTMLElement>('[role="menu"]');
    expect(menus).toHaveLength(2);
    const submenu = menus[1];
    expect(menu?.contains(submenu ?? null)).toBe(false);
    expect(submenu?.getAttribute('data-point-menu')).toBe(marker);
    expect(submenu?.closest('[data-point-menu]')).toBe(submenu);
  });
});
