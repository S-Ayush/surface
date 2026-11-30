/**
 * @vitest-environment jsdom
 */
// PLAN-020 S13 review fixes: the count button and the add button. Enter and Space on them must not
// reach the document's shortcut handler (`ShortcutProvider` listens for `keydown` on `document`),
// which could collapse the group or open a row. jsdom doesn't turn a key into a click, so each
// test sends what a browser sends: Enter is keydown then click; Space is keydown, keyup, click.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GroupHeader } from '../src/components/GroupHeader/GroupHeader.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const seen: string[] = [];
const onDocument = (event: Event) => seen.push(`${event.type}:${(event as KeyboardEvent).key}`);

beforeEach(() => {
  seen.length = 0;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  document.addEventListener('keydown', onDocument);
  document.addEventListener('keyup', onDocument);
});

afterEach(() => {
  document.removeEventListener('keydown', onDocument);
  document.removeEventListener('keyup', onDocument);
  act(() => root.unmount());
  host.remove();
});

function mount(props: Partial<Parameters<typeof GroupHeader>[0]> = {}) {
  act(() => {
    root.render(
      <GroupHeader
        name="In Progress"
        count={12}
        collapsed={false}
        onToggle={() => {}}
        rowIndex={1}
        {...props}
      />,
    );
  });
}

const key = (target: Element, type: 'keydown' | 'keyup', name: string) =>
  act(() => {
    target.dispatchEvent(new KeyboardEvent(type, { key: name, bubbles: true, cancelable: true }));
  });
const click = (target: Element) =>
  act(() => {
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });

const press = (target: HTMLElement, name: 'Enter' | ' ') => {
  target.focus();
  key(target, 'keydown', name);
  if (name === ' ') key(target, 'keyup', name);
  click(target);
};

describe('GroupHeader count button', () => {
  it('toggles once on a click and never collapses the group', () => {
    const onToggleCountMode = vi.fn();
    const onToggle = vi.fn();
    mount({ onToggleCountMode, onToggle, estimateLabel: '24 pts' });
    click(host.querySelector('button') as HTMLElement);
    expect(onToggleCountMode).toHaveBeenCalledOnce();
    expect(onToggle).not.toHaveBeenCalled();
  });

  it('is plain text, with no button, without a handler', () => {
    mount({ estimateLabel: '24 pts' });
    expect(host.querySelector('button')).toBeNull();
    expect(host.textContent).toContain('12');
  });

  it.each(['Enter', ' '] as const)(
    'on %j toggles once, does not collapse and keeps the key from the document',
    (name) => {
      const onToggleCountMode = vi.fn();
      const onToggle = vi.fn();
      mount({ onToggleCountMode, onToggle, estimateLabel: '24 pts' });
      press(host.querySelector('button') as HTMLElement, name);
      expect(onToggleCountMode).toHaveBeenCalledOnce();
      expect(onToggle).not.toHaveBeenCalled();
      expect(seen).toEqual([]);
    },
  );

  it('lets every other key through to the document shortcuts', () => {
    mount({ onToggleCountMode: () => {}, estimateLabel: '24 pts' });
    const button = host.querySelector('button') as HTMLElement;
    button.focus();
    key(button, 'keydown', 't');
    key(button, 'keydown', 'Escape');
    key(button, 'keyup', 'j');
    expect(seen).toEqual(['keydown:t', 'keydown:Escape', 'keyup:j']);
  });
});

describe('GroupHeader add button', () => {
  it.each(['Enter', ' '] as const)(
    'on %j adds once, does not collapse and keeps the key from the document',
    (name) => {
      const onAdd = vi.fn();
      const onToggle = vi.fn();
      mount({ onAdd, onToggle });
      press(host.querySelector('button') as HTMLElement, name);
      expect(onAdd).toHaveBeenCalledOnce();
      expect(onToggle).not.toHaveBeenCalled();
      expect(seen).toEqual([]);
    },
  );
});
