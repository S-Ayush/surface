/**
 * @vitest-environment jsdom
 */
// A menu reopened before the close of the last one has finished stays open. Radix returns focus
// from a timer after the content unmounts. A press handled before that timer (a busy main thread,
// a test) opens a new menu, and the old close must not pull focus out of it, which dismisses it.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Menu, type MenuEntry } from '../src/components/Menu/Menu.js';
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
afterEach(async () => {
  await act(async () => {
    root?.unmount();
    await Promise.resolve();
  });
  document.body.innerHTML = '';
});

const ITEMS: MenuEntry[] = [{ type: 'item', label: 'Duplicate', onSelect: () => undefined }];

/** A change and its renders, with no timer allowed to run. */
const now = (change: () => void) =>
  act(async () => {
    change();
    await Promise.resolve();
  });

const press = (target: Element) =>
  now(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });

describe('Menu', () => {
  it('stays open when reopened before the last close has returned focus', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await now(() => {
      root?.render(
        <OverlayProvider>
          <Menu trigger={<button type="button">Options</button>} items={ITEMS} />
        </OverlayProvider>,
      );
    });
    const trigger = host.querySelector('button') as HTMLButtonElement;
    trigger.focus();

    await press(trigger);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await now(() => {
      (document.querySelector('[role="menuitem"]') as HTMLElement).click();
    });
    expect(document.querySelector('[role="menu"]')).toBeNull();
    await press(trigger);
    // Let the first menu's close finish.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    vi.useRealTimers();
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
  });
});
