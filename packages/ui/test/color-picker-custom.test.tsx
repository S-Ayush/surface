// @vitest-environment jsdom
// PLAN-021 S17: the ColorPicker's custom mode, reused while its colour changes from outside (the
// host edits another view, resets, or stores the colour in another case).
import { act, createRef, useImperativeHandle, useState, type Ref } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ColorPicker } from '../src/components/ColorPicker/ColorPicker.js';
import type { LabelHue } from '../src/tokens.gen.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

const HUES: readonly LabelHue[] = ['gray', 'red', 'teal', 'blue'];

let root: Root | null = null;
let container: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container?.remove();
});

type Colour = { preset: LabelHue | undefined; custom: string | undefined };

type Outside = { set: (next: Colour) => void };
const outside = createRef<Outside>();
let lastEmitted: string | undefined;

/** A host that owns the colour and lets the test change it from outside, like a parent would. */
function Host({
  initial,
  normalise,
  handle,
}: {
  initial: Colour;
  normalise?: boolean;
  handle: Ref<Outside>;
}) {
  const [colour, setColour] = useState(initial);
  useImperativeHandle(handle, () => ({ set: setColour }));
  return (
    <ColorPicker
      aria-label="View color"
      hues={HUES}
      value={colour.preset}
      onValueChange={(preset) => setColour({ preset, custom: undefined })}
      custom={{
        value: colour.custom,
        onChange: (hex) => {
          lastEmitted = hex;
          setColour({ preset: undefined, custom: normalise === true ? hex.toLowerCase() : hex });
        },
      }}
    />
  );
}

async function mount(element: React.ReactElement) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(element);
    await Promise.resolve();
  });
}

function radio(name: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(`[role="radio"][aria-label="${name}"]`);
  if (found === null) throw new Error(`No swatch named ${name}`);
  return found;
}

const checked = (name: string) => radio(name).getAttribute('aria-checked') === 'true';

function field(): HTMLInputElement | null {
  return document.querySelector<HTMLInputElement>('input[placeholder="#3b82f6"]');
}

function type(input: HTMLInputElement, value: string) {
  act(() => {
    Reflect.set(HTMLInputElement.prototype, 'value', value, input);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function click(element: Element) {
  act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

describe('a ColorPicker whose colour changes from outside', () => {
  it('moves the selection from a custom colour to a preset and closes the field', async () => {
    await mount(<Host handle={outside} initial={{ preset: undefined, custom: '#3b82f6' }} />);
    expect(checked('Custom color')).toBe(true);
    expect(field()?.value).toBe('#3b82f6');
    act(() => outside.current?.set({ preset: 'red', custom: undefined }));
    expect(checked('Red')).toBe(true);
    expect(checked('Custom color')).toBe(false);
    expect(field()).toBeNull();
  });

  it('moves the selection from a preset to a custom colour and fills the field', async () => {
    await mount(<Host handle={outside} initial={{ preset: 'teal', custom: undefined }} />);
    expect(checked('Teal')).toBe(true);
    act(() => outside.current?.set({ preset: undefined, custom: '#ff8800' }));
    expect(checked('Custom color')).toBe(true);
    expect(checked('Teal')).toBe(false);
    expect(field()?.value).toBe('#ff8800');
  });

  it('leaves the open Custom choice when a preset arrives from outside', async () => {
    await mount(<Host handle={outside} initial={{ preset: 'teal', custom: undefined }} />);
    click(radio('Custom color'));
    expect(field()).not.toBeNull();
    expect(checked('Custom color')).toBe(true);
    act(() => outside.current?.set({ preset: 'blue', custom: undefined }));
    expect(checked('Blue')).toBe(true);
    expect(checked('Custom color')).toBe(false);
    expect(field()).toBeNull();
  });

  it('updates the field to another custom colour set from outside', async () => {
    await mount(<Host handle={outside} initial={{ preset: undefined, custom: '#3b82f6' }} />);
    act(() => outside.current?.set({ preset: undefined, custom: '#00ff00' }));
    expect(field()?.value).toBe('#00ff00');
  });

  it('does not overwrite text that is being typed when the colour changes from outside', async () => {
    await mount(<Host handle={outside} initial={{ preset: undefined, custom: '#3b82f6' }} />);
    const input = field();
    if (input === null) throw new Error('No field');
    act(() => input.focus());
    type(input, '#3b8');
    act(() => outside.current?.set({ preset: undefined, custom: '#00ff00' }));
    expect(field()?.value).toBe('#3b8');
  });
});

describe('a ColorPicker whose host stores what the user typed', () => {
  it('keeps the text as typed after its own valid change, even when the host lowercases it', async () => {
    lastEmitted = undefined;
    await mount(
      <Host handle={outside} initial={{ preset: 'teal', custom: undefined }} normalise />,
    );
    click(radio('Custom color'));
    const input = field();
    if (input === null) throw new Error('No field');
    act(() => input.focus());
    type(input, '#3B82F6');
    expect(lastEmitted).toBe('#3B82F6');
    expect(checked('Custom color')).toBe(true);
    expect(field()?.value).toBe('#3B82F6');
  });

  it('keeps the text after its own valid change when the field has lost focus', async () => {
    await mount(
      <Host handle={outside} initial={{ preset: undefined, custom: '#3b82f6' }} normalise />,
    );
    const input = field();
    if (input === null) throw new Error('No field');
    act(() => input.focus());
    type(input, '#AABBCC');
    act(() => input.blur());
    expect(field()?.value).toBe('#AABBCC');
  });

  it('does not call the host for text that is not #rrggbb', async () => {
    const onChange = vi.fn();
    await mount(
      <ColorPicker
        aria-label="View color"
        hues={HUES}
        value={undefined}
        onValueChange={vi.fn()}
        custom={{ value: undefined, onChange }}
      />,
    );
    click(radio('Custom color'));
    const input = field();
    if (input === null) throw new Error('No field');
    type(input, '#3b8');
    expect(onChange).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Enter a colour like #3b82f6.');
  });
});
