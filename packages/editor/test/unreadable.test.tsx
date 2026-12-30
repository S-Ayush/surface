// @vitest-environment jsdom
// SPEC-041 §4.5: a document this app can't read is shown read-only with a note, never as an empty
// editor.
import type { DocNodeJSON } from '@surface/domain';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UNREADABLE_DOC_MESSAGE } from '../src/readable.js';
import { RichTextEditor, type RichTextEditorHandle } from '../src/RichTextEditor.js';
import './support/layout.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

let root: Root | undefined;
const container = document.createElement('div');
document.body.append(container);

function render(node: ReactNode): void {
  root ??= createRoot(container);
  act(() => root?.render(node));
}

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
});

const note = () => container.querySelector('[role="alert"]')?.textContent;
const textbox = () => container.querySelector('[role="textbox"]');

/** What a later version might write: a node this one has never heard of, beside plain text. */
const fromNewer: DocNodeJSON = {
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [{ type: 'text', text: 'Before ' }, { type: 'poll' }],
    },
  ],
};

describe('a stored document from a newer version', () => {
  it('is not put into an open editor by `show`, which would empty it', () => {
    const handle: { current: RichTextEditorHandle | null } = { current: null };
    const mine: DocNodeJSON = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Mine' }] }],
    };
    render(<RichTextEditor ref={handle} mode="description" value={mine} />);
    act(() => handle.current?.show(fromNewer));
    expect(textbox()?.textContent).toBe('Mine');
  });

  it('shows its text and why it cannot be edited, with no editor to type in', () => {
    const changed = vi.fn();
    render(<RichTextEditor mode="description" value={fromNewer} onChange={changed} />);
    expect(note()).toBe(UNREADABLE_DOC_MESSAGE);
    expect(textbox()).toBeNull();
    expect(container.textContent).toContain('Before ');
    expect(container.textContent).toContain("Can't show this");
    expect(changed).not.toHaveBeenCalled();
  });

  it('takes the editor away when the text on screen is replaced by one', () => {
    const text: DocNodeJSON = { type: 'doc', content: [{ type: 'paragraph' }] };
    render(<RichTextEditor mode="comment" value={text} />);
    expect(textbox()).not.toBeNull();
    render(<RichTextEditor mode="comment" value={fromNewer} />);
    expect(textbox()).toBeNull();
    expect(note()).toBe(UNREADABLE_DOC_MESSAGE);
  });
});
