// @vitest-environment jsdom
// PLAN-021 S17 (SPEC-021 AC-36, D5): the view icon picker's Icons and Emojis tabs, search, swatches
// and custom colour; ViewIcon's rendering of a name, an emoji and a colour.
import { VIEW_ICONS } from '@surface/domain';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PickerEmoji } from '../src/components/EmojiPicker/model.js';
import { VIEW_ICON_COMPONENTS } from '../src/components/ViewIcon/icons.js';
import { ViewIcon } from '../src/components/ViewIcon/ViewIcon.js';
import { ViewIconPicker } from '../src/components/ViewIcon/ViewIconPicker.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

const DATA: readonly PickerEmoji[] = [
  { unicode: '🚀', label: 'rocket', shortcodes: ['rocket'], group: 5 },
  { unicode: '🎉', label: 'party popper', shortcodes: ['tada'], group: 6 },
];

let root: Root | null = null;
let container: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container?.remove();
});

async function mount(element: React.ReactElement) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(element);
    await Promise.resolve();
  });
}

function setValue(input: HTMLInputElement, value: string) {
  act(() => {
    Reflect.set(HTMLInputElement.prototype, 'value', value, input);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function click(element: Element | null) {
  act(() => {
    element?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

function input(selector: string): HTMLInputElement {
  const found = document.querySelector<HTMLInputElement>(selector);
  if (found === null) throw new Error(`Nothing matches ${selector}`);
  return found;
}

function byLabel(label: string): HTMLElement | null {
  return document.querySelector(`[aria-label="${label}"]`);
}

function picker(overrides: Partial<React.ComponentProps<typeof ViewIconPicker>> = {}) {
  const props = {
    icon: 'rocket',
    color: 'teal',
    onIconChange: vi.fn(),
    onColorChange: vi.fn(),
    loadEmoji: () => Promise.resolve(DATA),
    ...overrides,
  };
  return { props, element: <ViewIconPicker {...props} /> };
}

describe('ViewIcon', () => {
  it('has a component for every name in VIEW_ICONS', () => {
    expect(Object.keys(VIEW_ICON_COMPONENTS).sort()).toEqual([...VIEW_ICONS].sort());
  });

  it('draws a named icon with a preset colour, an emoji as is, and Layers by default', async () => {
    await mount(
      <>
        <ViewIcon icon="rocket" color="teal" label="Rocket" />
        <ViewIcon icon="🚀" color="teal" />
        <ViewIcon icon={null} />
      </>,
    );
    const [named, emoji, plain] = [...document.querySelectorAll('span')];
    expect(named?.getAttribute('role')).toBe('img');
    expect(named?.getAttribute('style')).toContain('--label-teal');
    expect(named?.querySelector('svg')).not.toBeNull();
    expect(emoji?.textContent).toBe('🚀');
    expect(emoji?.getAttribute('style')).toBeNull();
    expect(emoji?.getAttribute('aria-hidden')).toBe('true');
    expect(plain?.querySelector('svg')).not.toBeNull();
  });

  it.each(['calendar-range', '', '👍👍', '__proto__', 'constructor', 'rocket!', 'x👍'])(
    'shows the default icon, never the text, for the unknown icon %j',
    async (icon) => {
      await mount(<ViewIcon icon={icon} color="teal" />);
      const span = document.querySelector('span');
      expect(span?.querySelector('svg')).not.toBeNull();
      expect(span?.textContent).toBe('');
    },
  );

  it('shows one emoji of any kind as text', async () => {
    await mount(
      <>
        <ViewIcon icon="🇫🇷" />
        <ViewIcon icon="👍🏽" />
        <ViewIcon icon="1️⃣" />
      </>,
    );
    expect([...document.querySelectorAll('span')].map((span) => span.textContent)).toEqual([
      '🇫🇷',
      '👍🏽',
      '1️⃣',
    ]);
  });

  it('carries both themes’ values for a custom colour', async () => {
    await mount(<ViewIcon icon="rocket" color="#fde68a" />);
    const style = document.querySelector('span')?.getAttribute('style') ?? '';
    expect(style).toMatch(/--view-color-light: #[0-9a-f]{6}/);
    expect(style).toMatch(/--view-color-dark: #fde68a/);
    expect(style).toMatch(/--view-mark-light: #[0-9a-f]{6}/i);
    expect(style).toMatch(/--view-mark-dark: #[0-9a-f]{6}/i);
  });
});

describe('ViewIconPicker', () => {
  it('picks an icon from the grid and marks the chosen one', async () => {
    const { props, element } = picker();
    await mount(element);
    expect(byLabel('Rocket')?.getAttribute('aria-pressed')).toBe('true');
    click(byLabel('Bug'));
    expect(props.onIconChange).toHaveBeenCalledWith('bug');
  });

  it('offers only the preset colours when custom colours are off', async () => {
    await mount(picker({ color: null, customColor: false }).element);
    expect(byLabel('Violet')).not.toBeNull();
    expect(byLabel('Custom color')).toBeNull();
  });

  it('shows the categories and filters them by search', async () => {
    await mount(picker().element);
    expect(document.querySelectorAll('[role="group"][aria-label]').length).toBeGreaterThan(3);
    setValue(input('[aria-label="Search icons"]'), 'chart');
    expect(byLabel('Chart bar')).not.toBeNull();
    expect(byLabel('Rocket')).toBeNull();
    setValue(input('[aria-label="Search icons"]'), 'zzzz');
    expect(document.querySelector('[role="status"]')?.textContent).toContain('No icons match');
  });

  it('keeps one tab stop in the grid', async () => {
    await mount(picker().element);
    expect(document.querySelectorAll('button[data-icon][tabindex="0"]')).toHaveLength(1);
  });

  function arrow(from: string, key: string) {
    const button = byLabel(from);
    act(() => button?.focus());
    act(() => {
      button?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
    return document.activeElement?.getAttribute('aria-label');
  }

  it('moves to the icon below, across categories and into shorter rows', async () => {
    await mount(picker().element);
    expect(arrow('Layers', 'ArrowDown')).toBe('Archive');
    expect(arrow('Search', 'ArrowDown')).toBe('Rocket');
    expect(arrow('Funnel', 'ArrowDown')).toBe('Search');
    expect(arrow('Bug', 'ArrowUp')).toBe('Search');
  });

  it.each([
    ['Alt', { altKey: true }, 'ArrowLeft'],
    ['Ctrl', { ctrlKey: true }, 'ArrowRight'],
    ['Cmd', { metaKey: true }, 'ArrowUp'],
    ['Cmd', { metaKey: true }, 'ArrowDown'],
    ['Alt', { altKey: true }, 'Home'],
  ])(
    'leaves %s+%s to the browser: focus stays and the event is not cancelled',
    async (_, mods, key) => {
      await mount(picker().element);
      const button = byLabel('Rocket');
      act(() => button?.focus());
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods });
      act(() => {
        button?.dispatchEvent(event);
      });
      expect(document.activeElement).toBe(button);
      expect(event.defaultPrevented).toBe(false);
    },
  );

  it('stays on the first and last icon at the edges', async () => {
    await mount(picker().element);
    expect(arrow('Layers', 'ArrowUp')).toBe('Layers');
    expect(arrow('Compass', 'ArrowDown')).toBe('Compass');
    expect(arrow('Rocket', 'End')).toBe('Compass');
    expect(arrow('Rocket', 'Home')).toBe('Layers');
  });

  it('moves between categories inside search results', async () => {
    await mount(picker().element);
    setValue(input('[aria-label="Search icons"]'), 'pen');
    expect(arrow('Folder open', 'ArrowDown')).toBe('Book open');
    expect(arrow('Book open', 'ArrowDown')).toBe('Pen');
    expect(arrow('Pen', 'ArrowDown')).toBe('Pen');
    expect(arrow('Pen', 'ArrowUp')).toBe('Book open');
  });

  it('offers nine presets, picks one, and has a Custom swatch', async () => {
    const { props, element } = picker({ color: null });
    await mount(element);
    const group = document.querySelector('[aria-label="View color"]');
    expect(group?.querySelectorAll('[role="radio"]')).toHaveLength(10);
    click(byLabel('Violet'));
    expect(props.onColorChange).toHaveBeenCalledWith('violet');
    expect(byLabel('Amber')).toBeNull();
  });

  it('takes a custom #rrggbb, previews it in both themes and says how to fix a bad one', async () => {
    const { props, element } = picker({ color: null });
    await mount(element);
    click(byLabel('Custom color'));
    const field = input('input[placeholder="#3b82f6"]');
    setValue(field, '#3b8');
    expect(document.body.textContent).toContain('Enter a colour like #3b82f6.');
    expect(props.onColorChange).not.toHaveBeenCalled();
    setValue(field, '#3b82f6');
    expect(document.body.textContent).not.toContain('Enter a colour like #3b82f6.');
    expect(props.onColorChange).toHaveBeenCalledWith('#3b82f6');
    const previews = document.querySelectorAll('[data-theme]');
    expect([...previews].map((p) => p.getAttribute('data-theme'))).toEqual(['light', 'dark']);
  });

  it('opens with the custom field when the colour is custom', async () => {
    await mount(picker({ color: '#3b82f6' }).element);
    expect(document.querySelector<HTMLInputElement>('input[placeholder="#3b82f6"]')?.value).toBe(
      '#3b82f6',
    );
  });

  it('lists the bundled emoji on the Emojis tab and picks one', async () => {
    const { props, element } = picker();
    await mount(element);
    const tab = [...document.querySelectorAll('[role="tab"]')].find(
      (t) => t.textContent === 'Emojis',
    );
    await act(async () => {
      tab?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      tab?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(byLabel('rocket')).not.toBeNull();
    expect(byLabel('party popper')).not.toBeNull();
    click(byLabel('party popper'));
    expect(props.onIconChange).toHaveBeenCalledWith('🎉');
  });
});
