// @vitest-environment jsdom
// SPEC-041 §7 "Keyboard" and "Opening from an editor": a chip is one step for the caret. A press
// on one leaves the browser's caret inside the chip's own text, which takes no typing, so the
// editor has to read it and put the caret beside the chip.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MentionProvider } from '../src/mention/provider.js';
import { destroyAll, docOf, makeEditor } from './support/web-editor.js';

afterEach(destroyAll);

const ADA = '00000000-0000-7000-8000-000000000001';
const mentions: MentionProvider = {
  search: () => [],
  resolve: () => ({ label: '@ada' }),
  findIssue: () => null,
};
const content = docOf({
  type: 'paragraph',
  content: [
    { type: 'text', text: 'ask ' },
    { type: 'mention', attrs: { kind: 'user', id: ADA } },
    { type: 'text', text: ' today' },
  ],
});
/** The chip starts after the paragraph's opening and `ask `. */
const BEFORE = 5;

describe('a caret the browser puts inside a chip', () => {
  it.each(['comment', 'description'] as const)('moves beside the chip, in a %s', async (mode) => {
    const { editor } = makeEditor({ mode, content, mentions });
    editor.view.focus();
    editor.commands.setTextSelection(1);
    const text = editor.view.dom.querySelector('[data-type="mention"]')?.firstChild;
    expect(text?.textContent).toBe('@ada');

    document.getSelection()?.collapse(text ?? null, 2);
    document.dispatchEvent(new Event('selectionchange'));

    await vi.waitFor(() => {
      const { selection } = editor.state;
      expect(selection.empty).toBe(true);
      expect([BEFORE, BEFORE + 1]).toContain(selection.from);
    });
  });
});
