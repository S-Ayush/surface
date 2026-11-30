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

  it('carries both themes’ values for a custom colour', async () => {
    await mount(<ViewIcon icon="rocket" color="#fde68a" />);
    const style = document.querySelector('span')?.getAttribute('style') ?? '';
    expect(style).toMatch(/--view-color-light: #[0-9a-f]{6}/);
    expect(style).toMatch(/--view-color-dark: #fde68a/);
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

  it('shows the categories and filters them by search', async () => {
    await mount(picker().element);
    expect(document.querySelectorAll('[role="group"][aria-label]').length).toBeGreaterThan(3);
    setValue(document.querySelector<HTMLInputElement>('[aria-label="Search icons"]')!, 'chart');
    expect(byLabel('Chart bar')).not.toBeNull();
    expect(byLabel('Rocket')).toBeNull();
    setValue(document.querySelector<HTMLInputElement>('[aria-label="Search icons"]')!, 'zzzz');
    expect(document.querySelector('[role="status"]')?.textContent).toContain('No icons match');
  });

  it('moves between icons with the arrow keys and keeps one tab stop', async () => {
    await mount(picker().element);
    expect(document.querySelectorAll('button[data-icon][tabindex="0"]')).toHaveLength(1);
    const rocket = byLabel('Rocket');
    act(() => rocket?.focus());
    act(() => {
      rocket?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(document.activeElement).not.toBe(rocket);
    expect(document.activeElement?.getAttribute('data-icon')).not.toBeNull();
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
    const field = document.querySelector<HTMLInputElement>('input[placeholder="#3b82f6"]')!;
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
