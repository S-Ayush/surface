// @vitest-environment jsdom
// The host's `value` shown in the editor (`showValue`, PLAN-014 S4b review). A description saved
// with another issue's image is stored pointing at this issue's copy (SPEC-014 §4.3), and the
// saver hands the editor the copy's id: only that attribute changes, in place, so the cursor, the
// text typed since and the undo history stay. Anything else still replaces the content.
import type { DocNodeJSON } from '@surface/domain';
import { undo } from '@tiptap/pm/history';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { showValue, toContent } from '../src/content.js';
import { destroyAll, docOf, makeEditor, paragraph, type } from './support/web-editor.js';

afterEach(destroyAll);

const SOURCE = '01940000-0000-7000-8000-00000000000a';
const COPY = '01940000-0000-7000-8000-0000000000aa';

/** The editor's own JSON with every `src` naming `from` pointed at `to`. */
function renamed(json: DocNodeJSON, from: string, to: string): DocNodeJSON {
  return JSON.parse(
    JSON.stringify(json).replaceAll(`/files/${from}`, `/files/${to}`),
  ) as DocNodeJSON;
}

function withImage() {
  const harness = makeEditor({
    mode: 'description',
    content: docOf(paragraph('Pasted'), {
      type: 'image',
      attrs: { src: `/files/${SOURCE}`, alt: null },
    }),
  });
  // The cursor after "Past"; the user typed there after the save went out.
  harness.editor.commands.setTextSelection(5);
  type(harness.editor, 'X');
  return harness;
}

describe('showValue', () => {
  it('renames a file in place: the selection and the text typed since stay', () => {
    const h = withImage();
    const { editor } = h;
    const before = h.json();
    const { from, to } = editor.state.selection;
    const updates = vi.fn();
    editor.on('update', updates);

    showValue(editor, renamed(before, SOURCE, COPY));

    expect(h.json()).toEqual(renamed(before, SOURCE, COPY));
    expect(editor.state.doc.textContent).toBe('PastXed');
    expect([editor.state.selection.from, editor.state.selection.to]).toEqual([from, to]);
    // The host's own value: no change event goes back to it.
    expect(updates).not.toHaveBeenCalled();
  });

  it('keeps the rename out of the undo history: undo takes back the typing, not the id', () => {
    const h = withImage();
    const { editor } = h;
    showValue(editor, renamed(h.json(), SOURCE, COPY));
    undo(editor.state, (tr) => {
      editor.view.dispatch(tr);
    });
    expect(editor.state.doc.textContent).toBe('Pasted');
    expect(JSON.stringify(h.json())).toContain(COPY);
    expect(JSON.stringify(h.json())).not.toContain(SOURCE);
  });

  it('replaces the content when more than file srcs differ', () => {
    const h = withImage();
    const { editor } = h;
    const other = docOf(paragraph('Someone else’s text'));
    showValue(editor, other);
    expect(h.json()).toEqual(other);
  });

  it('does nothing when the editor holds the value already', () => {
    const h = withImage();
    const { editor } = h;
    const doc = editor.state.doc;
    const transactions = vi.fn();
    editor.on('transaction', transactions);
    showValue(editor, h.json());
    expect(editor.state.doc).toBe(doc);
    expect(transactions).not.toHaveBeenCalled();
  });
});

// SPEC-045 §4.3 item 2, AC-6, E-7: a merged document is applied under the person typing.
describe('showing a merged document', () => {
  const list = (...items: string[]): DocNodeJSON => ({
    type: 'bulletList',
    content: items.map((text) => ({ type: 'listItem', content: [paragraph(text)] })),
  });
  const content = docOf(paragraph('one'), paragraph('two'), list('a', 'b'), paragraph('three'));
  const merged = docOf(
    paragraph('one, theirs'),
    paragraph('two'),
    list('a', 'b', 'c'),
    paragraph('three'),
    paragraph('four'),
  );

  /** The cursor at the end of "two", where the user is typing. */
  function typing() {
    const harness = makeEditor({ mode: 'description', content });
    harness.editor.commands.setTextSelection(9);
    type(harness.editor, '!');
    return harness;
  }
  const mine = docOf(
    paragraph('one, theirs'),
    paragraph('two!'),
    ...(merged.content ?? []).slice(2),
  );

  it('keeps the cursor where the person is typing', () => {
    const h = typing();
    showValue(h.editor, mine);
    type(h.editor, '?');
    expect(h.editor.state.doc.child(1).textContent).toBe('two!?');
    expect(h.editor.state.doc.childCount).toBe(5);
  });

  it('gives exactly the document, whatever differs', () => {
    const h = typing();
    for (const next of [
      docOf(paragraph('aaaa')),
      docOf(paragraph('aa')),
      docOf(paragraph('aaaaaa')),
      docOf(list('x'), list('y')),
      content,
    ]) {
      showValue(h.editor, next);
      expect(h.json()).toEqual(next);
    }
  });
});

// SPEC-045 E-7: after someone else's change, what was typed before it can't be undone, so undo and
// redo never take or repeat words; what is typed after it can.
describe('undo after an outside change', () => {
  type Harness = ReturnType<typeof makeEditor>;
  /** The keys as the browser gives them: through the view, which applies what they dispatch. */
  const keydown = ({ editor }: Harness, key: 'z' | 'y') => {
    const event = new KeyboardEvent('keydown', { key, ctrlKey: true });
    editor.view.someProp('handleKeyDown', (handle) => handle(editor.view, event) === true);
  };
  /** The browser's own Undo and Redo (Edit menu, context menu). */
  const menu = ({ editor }: Harness, inputType: 'historyUndo' | 'historyRedo') => {
    const event = new InputEvent('beforeinput', { inputType, cancelable: true, bubbles: true });
    editor.view.dom.dispatchEvent(event);
    return event;
  };
  const texts = ({ editor }: Harness) => {
    const out: string[] = [];
    editor.state.doc.descendants((node) => {
      if (node.isTextblock) out.push(node.textContent);
    });
    return out;
  };
  const list = (...items: string[]): DocNodeJSON => ({
    type: 'bulletList',
    content: items.map((text) => ({ type: 'listItem', content: [paragraph(text)] })),
  });
  const start = () => makeEditor({ mode: 'description', content: docOf(paragraph('A')) });
  /** ` one`, a new paragraph, `two`: typed here in one go. */
  function typed() {
    const h = start();
    h.editor.commands.setTextSelection(2);
    type(h.editor, ' one');
    h.editor.commands.splitBlock();
    type(h.editor, 'two');
    return h;
  }
  /** Every way to undo and redo, and more than once. */
  function undoRedo(h: Harness) {
    for (const key of ['z', 'z', 'y', 'z', 'y', 'y'] as const) keydown(h, key);
    menu(h, 'historyUndo');
    menu(h, 'historyRedo');
    menu(h, 'historyUndo');
  }

  it.each([
    {
      name: 'an item they added to a list typed here',
      mine: (h: Harness) => {
        h.editor.commands.insertContentAt(h.editor.state.doc.content.size, toContent(list('mine')));
      },
      theirs: docOf(paragraph('A'), list('mine', 'theirs')),
    },
    {
      name: 'a paragraph they put between two typed here',
      mine: (h: Harness) => {
        h.editor.commands.setTextSelection(2);
        type(h.editor, ' one');
        h.editor.commands.splitBlock();
        type(h.editor, 'two');
      },
      theirs: docOf(paragraph('A one'), paragraph('theirs'), paragraph('two')),
    },
    {
      name: 'words that landed inside the typing',
      mine: (h: Harness) => {
        h.editor.commands.setTextSelection(2);
        type(h.editor, ' hello world');
      },
      theirs: docOf(paragraph('A hello THEIRS world')),
    },
  ])('neither loses nor repeats $name', ({ mine, theirs }) => {
    const h = start();
    mine(h);
    showValue(h.editor, theirs);
    undoRedo(h);
    expect(h.json()).toEqual(theirs);
  });

  it.each([
    {
      name: 'Enter at the end of their paragraph',
      edit: (h: Harness) => {
        h.editor.commands.setTextSelection(10);
        h.editor.commands.splitBlock();
      },
    },
    {
      name: 'Backspace in the empty line after it',
      edit: (h: Harness) => {
        h.editor.commands.setTextSelection(h.editor.state.doc.content.size - 1);
        h.editor.commands.joinBackward();
      },
    },
  ])('keeps their words when $name is undone', ({ edit }) => {
    const h = start();
    showValue(h.editor, docOf(paragraph('A'), paragraph('theirs'), paragraph()));
    edit(h);
    for (let i = 0; i < 6; i += 1) keydown(h, 'z');
    expect(texts(h)).toEqual(['A', 'theirs', '']);
  });

  it('still undoes and redoes what is typed after it, and nothing from before', () => {
    const h = typed();
    const theirs = docOf(paragraph('A one'), paragraph('theirs'), paragraph('two'));
    showValue(h.editor, theirs);
    h.editor.commands.setTextSelection(h.editor.state.doc.content.size - 1);
    type(h.editor, ' more');
    keydown(h, 'z');
    keydown(h, 'z');
    expect(h.json()).toEqual(theirs);
    keydown(h, 'y');
    expect(texts(h)).toEqual(['A one', 'theirs', 'two more']);
    menu(h, 'historyUndo');
    expect(h.json()).toEqual(theirs);
  });

  it('keeps the browser’s own undo from acting with nothing to undo', () => {
    const h = typed();
    showValue(h.editor, docOf(paragraph('A'), paragraph('theirs')));
    expect(menu(h, 'historyUndo').defaultPrevented).toBe(true);
  });

  it('keeps the history when the value is what the editor holds: the echo of a save', () => {
    const h = typed();
    showValue(h.editor, h.json());
    keydown(h, 'z');
    expect(texts(h)).toEqual(['A']);
  });

  it('keeps the cursor’s place in the replaced paragraph', () => {
    const h = start();
    h.editor.commands.setTextSelection(2);
    type(h.editor, ' hello world');
    h.editor.commands.setTextSelection(8);
    showValue(h.editor, docOf(paragraph('Z A hello world')));
    type(h.editor, '|');
    expect(texts(h)).toEqual(['Z A hello| world']);
  });
});
