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

  it('is not undone by Mod+Z: only the person’s own typing is', () => {
    const h = typing();
    showValue(h.editor, mine);
    undo(h.editor.state, (tr) => {
      h.editor.view.dispatch(tr);
    });
    expect(h.json()).toEqual(merged);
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

// SPEC-045 E-7: Mod+Z takes back only the person's own typing, also where the other person's words
// landed inside it.
describe('undo after an outside change to text typed here', () => {
  /** The key as the browser gives it: through the view, which applies what undo dispatches. */
  const modZ = ({ editor }: ReturnType<typeof makeEditor>) => {
    const event = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true });
    editor.view.someProp('handleKeyDown', (handle) => handle(editor.view, event) === true);
  };
  const texts = (h: ReturnType<typeof makeEditor>) =>
    Array.from(
      { length: h.editor.state.doc.childCount },
      (_, i) => h.editor.state.doc.child(i).textContent,
    );
  /** `first` typed at the end of the first of two paragraphs. */
  function typed() {
    const h = makeEditor({ mode: 'description', content: docOf(paragraph('A'), paragraph('B')) });
    h.editor.commands.setTextSelection(2);
    type(h.editor, ' hello world');
    return h;
  }

  it('never deletes words that landed inside the typing', () => {
    const h = typed();
    showValue(h.editor, docOf(paragraph('A hello THEIRS world'), paragraph('B')));
    modZ(h);
    modZ(h);
    expect(texts(h)).toEqual(['A hello THEIRS world', 'B']);
  });

  it('keeps the cursor’s place in the replaced paragraph', () => {
    const h = typed();
    h.editor.commands.setTextSelection(8);
    showValue(h.editor, docOf(paragraph('Z A hello world'), paragraph('B')));
    type(h.editor, '|');
    expect(texts(h)[0]).toBe('Z A hello| world');
  });

  it('still undoes typing elsewhere, skipping what can no longer be undone', () => {
    const h = makeEditor({ mode: 'description', content: docOf(paragraph('A'), paragraph('B')) });
    h.editor.commands.setTextSelection(5);
    type(h.editor, ' early');
    vi.useFakeTimers({ now: Date.now() + 10_000 });
    h.editor.commands.setTextSelection(2);
    type(h.editor, ' late');
    vi.useRealTimers();
    showValue(h.editor, docOf(paragraph('A late, edited'), paragraph('B early')));
    // One press: the newer typing is gone with its paragraph, so the older one is what is undone.
    modZ(h);
    expect(texts(h)).toEqual(['A late, edited', 'B']);
  });

  it('ends when the transaction is held back, as TipTap’s own shortcut command holds it', () => {
    const h = typed();
    showValue(h.editor, docOf(paragraph('Their A'), paragraph('B')));
    expect(h.editor.commands.keyboardShortcut('Mod-z')).toBe(true);
  });

  it('keeps a paragraph they put inside two typed here in one go', () => {
    const h = makeEditor({ mode: 'description', content: docOf(paragraph('A')) });
    h.editor.commands.setTextSelection(2);
    type(h.editor, ' one');
    h.editor.commands.splitBlock();
    type(h.editor, 'two');
    showValue(h.editor, docOf(paragraph('A one'), paragraph('theirs'), paragraph('two')));
    for (let i = 0; i < 4; i += 1) modZ(h);
    expect(texts(h)).toContain('theirs');
  });

  it('keeps a list item they added to a list typed here', () => {
    const list = (...items: string[]): DocNodeJSON => ({
      type: 'bulletList',
      content: items.map((text) => ({ type: 'listItem', content: [paragraph(text)] })),
    });
    const h = makeEditor({ mode: 'description', content: docOf(paragraph('A')) });
    h.editor.commands.insertContentAt(h.editor.state.doc.content.size, toContent(list('mine')));
    showValue(h.editor, docOf(paragraph('A'), list('mine', 'theirs')));
    for (let i = 0; i < 4; i += 1) modZ(h);
    expect(h.editor.state.doc.textContent).toContain('theirs');
  });

  it('never deletes a paragraph added after one typed here that they also edited', () => {
    const h = makeEditor({ mode: 'description', content: docOf(paragraph('A')) });
    h.editor.commands.setTextSelection(2);
    h.editor.commands.splitBlock();
    type(h.editor, 'mine');
    showValue(h.editor, docOf(paragraph('A'), paragraph('mine, edited'), paragraph('theirs')));
    modZ(h);
    modZ(h);
    expect(texts(h)).toEqual(['A', 'mine, edited', 'theirs']);
  });
});
