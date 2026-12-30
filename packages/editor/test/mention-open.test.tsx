// @vitest-environment jsdom
// SPEC-041 §3 flow 3: a chip in a description opens what it names, by mouse or by `Alt+Enter`.
import type { DocNodeJSON } from '@surface/domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MentionProvider } from '../src/mention/provider.js';
import { destroyAll, docOf, makeEditor, press } from './support/web-editor.js';

afterEach(destroyAll);
// jsdom has no layout; ProseMirror asks for it on a press.
document.elementFromPoint = () => null;

const ID = '0190f3b2-7c1a-7d4e-9a1b-2c3d4e5f6a7b';
const REF = { kind: 'issue', id: ID };
const content: DocNodeJSON = docOf({
  type: 'paragraph',
  content: [
    { type: 'text', text: 'See ' },
    { type: 'mention', attrs: REF },
    { type: 'text', text: ' today' },
  ],
});

function setup(mode: 'description' | 'comment' = 'description') {
  const open = vi.fn<NonNullable<MentionProvider['open']>>(() => true);
  const provider: MentionProvider = {
    search: () => [],
    resolve: () => ({ label: 'ENG-1' }),
    findIssue: () => null,
    open,
  };
  const harness = makeEditor({ mode, content, mentions: provider });
  const chip = () => {
    const found = harness.editor.view.dom.querySelector('[data-type="mention"]');
    if (found === null) throw new Error('no chip');
    return found;
  };
  /** A press and release on the chip, the pointer moving `by` pixels between. */
  const click = (init: MouseEventInit = {}, by = 0) => {
    const base = { bubbles: true, cancelable: true, button: 0, ...init };
    chip().dispatchEvent(new MouseEvent('mousedown', base));
    chip().dispatchEvent(new MouseEvent('click', { ...base, clientX: by }));
  };
  return { open, harness, click };
}

/** The position just after the chip: the paragraph opens at 0, then "See ". */
const AFTER_CHIP = 6;

describe('clicking a chip in a description', () => {
  it('opens it, in a new tab with Cmd or Ctrl', () => {
    const { open, click } = setup();
    click();
    expect(open).toHaveBeenLastCalledWith(REF, { newTab: false });
    click({ metaKey: true });
    expect(open).toHaveBeenLastCalledWith(REF, { newTab: true });
    click({ ctrlKey: true });
    expect(open).toHaveBeenLastCalledWith(REF, { newTab: true });
    expect(open).toHaveBeenCalledTimes(3);
  });

  it('leaves selecting alone: a drag and Shift', () => {
    const { open, click } = setup();
    click({}, 40);
    click({ shiftKey: true });
    expect(open).not.toHaveBeenCalled();
  });

  // In a browser the selection at the time of a click may be an earlier one, or the block that
  // ProseMirror's own Cmd+click selects: neither is the user selecting over the chip.
  it('opens with text selected', () => {
    const { open, click, harness } = setup();
    harness.editor.commands.setTextSelection({ from: 1, to: 8 });
    click();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('keeps Cmd+click from selecting the block around the chip', () => {
    const { harness } = setup();
    const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true, metaKey: true });
    harness.editor.view.dom.querySelector('[data-type="mention"]')?.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it('does nothing while a comment is written', () => {
    const { open, click } = setup('comment');
    click();
    expect(open).not.toHaveBeenCalled();
  });
});

describe('Alt+Enter beside a chip', () => {
  it('opens it from either side', () => {
    const { open, harness } = setup();
    for (const at of [AFTER_CHIP, AFTER_CHIP - 1]) {
      harness.editor.commands.setTextSelection(at);
      const event = press(harness.editor, { key: 'Enter', alt: true });
      expect(event.defaultPrevented).toBe(true);
    }
    expect(open.mock.calls).toEqual([
      [REF, { newTab: false }],
      [REF, { newTab: false }],
    ]);
  });

  it('is left alone elsewhere, and Tab is not taken', () => {
    const { open, harness } = setup();
    harness.editor.commands.setTextSelection(2);
    press(harness.editor, { key: 'Enter', alt: true });
    harness.editor.commands.setTextSelection(AFTER_CHIP);
    expect(press(harness.editor, { key: 'Tab' }).defaultPrevented).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });
});
