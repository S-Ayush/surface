/**
 * @vitest-environment jsdom
 */
// PLAN-020 S17 interaction tests (AC-4 component half, E37): handlers fire with the right values,
// the disabled reverse button stays inert but focusable, focus goes in on open and where it goes
// back on Esc. Structure is in `display-options.test.tsx`; axe is in the stories.
import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  DisplayOptions,
  type DisplayOptionsProps,
} from '../src/components/DisplayOptions/DisplayOptions.js';
import { TooltipProvider } from '../src/components/Tooltip/Tooltip.js';
import { ViewToolbar } from '../src/components/ViewToolbar/ViewToolbar.js';
import { OverlayProvider } from '../src/overlays/OverlayProvider.js';
import { PlatformProvider } from '../src/platform.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class NoResize {
  observe() {}
  unobserve() {}
  disconnect() {}
}
beforeAll(() => {
  globalThis.ResizeObserver ??= NoResize;
});

const run = (fn: () => void) =>
  act(async () => {
    fn();
    await Promise.resolve();
  });

let root: Root | undefined;
let host: HTMLElement | undefined;

const wrap = (node: ReactNode) => (
  <PlatformProvider platform="mac">
    <TooltipProvider>
      <OverlayProvider>{node}</OverlayProvider>
    </TooltipProvider>
  </PlatformProvider>
);

async function render(node: ReactNode) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await run(() => root?.render(wrap(node)));
}

afterEach(async () => {
  await run(() => root?.unmount());
  host?.remove();
  document.body.replaceChildren();
  root = undefined;
});

const byName = (name: string): HTMLElement => {
  const found = [...document.querySelectorAll<HTMLElement>('button, [role="radio"]')].find(
    (el) => el.getAttribute('aria-label') === name || el.textContent === name,
  );
  if (found === undefined) throw new Error(`No control named "${name}"`);
  return found;
};

const choices = [
  { value: 'a', label: 'A' },
  { value: 'b', label: 'B' },
];
const noop = () => undefined;

function props(over: Partial<DisplayOptionsProps> = {}): DisplayOptionsProps {
  return {
    layout: 'list',
    onLayoutChange: noop,
    grouping: { value: 'a', choices, onChange: noop },
    ordering: { value: 'a', choices, onChange: noop },
    reversed: false,
    onReversedChange: noop,
    properties: [
      { id: 'labels', label: 'Labels', shown: true },
      { id: 'due', label: 'Due date', shown: false },
    ],
    onPropertyToggle: noop,
    ...over,
  };
}

describe('the reverse button', () => {
  it('ignores clicks and keys while disabled, stays focusable, and works once enabled', async () => {
    const onReversedChange = vi.fn();
    await render(<DisplayOptions {...props({ reverseDisabled: true, onReversedChange })} />);
    const button = byName('Reverse order');
    await run(() => {
      button.click();
    });
    await run(() => {
      for (const key of ['Enter', ' ']) {
        button.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
        button.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true }));
      }
    });
    expect(onReversedChange).not.toHaveBeenCalled();
    expect(button.hasAttribute('disabled')).toBe(false);
    button.focus();
    expect(document.activeElement).toBe(button);

    await run(() => root?.render(wrap(<DisplayOptions {...props({ onReversedChange })} />)));
    await run(() => {
      byName('Reverse order').click();
    });
    expect(onReversedChange).toHaveBeenCalledExactlyOnceWith(true);
  });
});

describe('the footer and the chips', () => {
  it('calls Reset and Set as default', async () => {
    const onReset = vi.fn();
    const onSetDefault = vi.fn();
    await render(
      <DisplayOptions
        {...props({ showReset: true, showSetDefault: true, onReset, onSetDefault })}
      />,
    );
    await run(() => {
      byName('Reset to default').click();
    });
    expect(onReset).toHaveBeenCalledOnce();
    expect(onSetDefault).not.toHaveBeenCalled();
    await run(() => {
      byName('Set as default').click();
    });
    expect(onSetDefault).toHaveBeenCalledOnce();
  });

  it('hands back the property id and the opposite of its state, both ways', async () => {
    const onPropertyToggle = vi.fn();
    await render(<DisplayOptions {...props({ onPropertyToggle })} />);
    await run(() => {
      byName('Show Labels').click();
    });
    expect(onPropertyToggle).toHaveBeenLastCalledWith('labels', false);
    await run(() => {
      byName('Show Due date').click();
    });
    expect(onPropertyToggle).toHaveBeenLastCalledWith('due', true);
  });
});

describe('ViewToolbar', () => {
  it('shows Mod+B on both layout buttons and calls onLayoutChange with the right value', async () => {
    const onLayoutChange = vi.fn();
    await render(
      <ViewToolbar
        layout="list"
        onLayoutChange={onLayoutChange}
        displayOpen={false}
        onDisplayOpenChange={noop}
        displayOptions={null}
      />,
    );
    for (const name of ['List layout', 'Board layout']) {
      expect(byName(name).getAttribute('aria-keyshortcuts')).toBe('Meta+B');
      await run(() => {
        byName(name).focus();
      });
      // Radix opens a tooltip on keyboard focus; its Kbd shows the chord.
      const tip = document.querySelector('[role="tooltip"]');
      expect(tip?.textContent).toContain(name);
      expect(tip?.textContent).toContain('B');
      await run(() => {
        byName(name).blur();
      });
    }
    await run(() => {
      byName('Board layout').click();
    });
    expect(onLayoutChange).toHaveBeenLastCalledWith('board');
    await run(() => {
      byName('List layout').click();
    });
    expect(onLayoutChange).toHaveBeenLastCalledWith('list');
  });

  it('shows a narrow list with no layout toggle and no Layout or properties in Display', async () => {
    await render(
      <ViewToolbar
        layout="list"
        narrow
        onLayoutChange={noop}
        displayOpen
        onDisplayOpenChange={noop}
        displayOptions={<DisplayOptions {...props({ narrow: true })} />}
      />,
    );
    expect(document.querySelector('[aria-label="List layout"]')).toBeNull();
    expect(document.querySelector('[role="dialog"] [role="radiogroup"]')).toBeNull();
    expect(document.body.textContent).not.toContain('Display properties');
    expect(document.body.textContent).toContain('Grouping');
  });
});

describe('the popover and focus (SPEC-020 §3.1 items 1 and 3)', () => {
  function Page({ onOpenChange }: { onOpenChange?: (open: boolean) => void }) {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" id="row">
          ENG-1 Fix login
        </button>
        <button
          type="button"
          id="open"
          onClick={() => {
            setOpen(true);
          }}
        >
          Shift+V
        </button>
        <ViewToolbar
          layout="list"
          onLayoutChange={noop}
          displayOpen={open}
          onDisplayOpenChange={(next) => {
            setOpen(next);
            onOpenChange?.(next);
          }}
          displayOptions={<DisplayOptions {...props()} />}
        />
      </>
    );
  }

  it('moves focus into the popover on open', async () => {
    await render(<Page />);
    document.getElementById('row')?.focus();
    await run(() => {
      document.getElementById('open')?.click();
    });
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.contains(document.activeElement)).toBe(true);
    // Layout's radio group is first in the popover; Radix focuses its first tabbable control.
    expect(document.activeElement).toBe(
      dialog?.querySelector('button, select, [role="radio"]') ?? null,
    );
  });

  it('on Esc returns focus to the Display button, not the row it was opened from', async () => {
    const onOpenChange = vi.fn();
    await render(<Page onOpenChange={onOpenChange} />);
    const row = document.getElementById('row');
    row?.focus();
    await run(() => {
      document.getElementById('open')?.click();
    });
    await run(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    expect(document.activeElement?.textContent).toContain('Display');
    expect(document.activeElement).not.toBe(row);
  });
});
