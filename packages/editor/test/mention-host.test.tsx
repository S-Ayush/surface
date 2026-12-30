// @vitest-environment jsdom
// SPEC-041 §7: the host's chip goes inside the editor's and `DocView`'s, so it can change with
// what it names.
import type { DocNodeJSON, MentionRef } from '@surface/domain';
import type { Editor } from '@tiptap/core';
import { act, createRef, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { DocView } from '../src/DocView.js';
import type { MentionProvider } from '../src/mention/provider.js';
import { RichTextEditor, type RichTextEditorHandle } from '../src/RichTextEditor.js';
import './support/layout.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

let root: Root | undefined;
const container = document.createElement('div');
document.body.append(container);

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
});

async function render(node: ReactNode): Promise<void> {
  root ??= createRoot(container);
  // TipTap draws node views after the editor mounts.
  await act(async () => {
    root?.render(node);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const mention: MentionRef = { kind: 'user', id: '00000000-0000-7000-8000-000000000001' };
const doc: DocNodeJSON = {
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'mention', attrs: { ...mention } }] }],
};
const chip = () => container.querySelector('[data-kind="user"]');

/** TipTap leaves its editor on the element it draws in. */
function viewOf(root: HTMLElement): Editor['view'] {
  const dom = root.querySelector('.ProseMirror');
  return (Reflect.get(dom ?? {}, 'editor') as Editor).view;
}

const plain: MentionProvider = {
  search: () => [],
  resolve: () => ({ label: '@ada' }),
  findIssue: () => null,
};
const provider: MentionProvider = {
  ...plain,
  render: (ref) => <b data-live={ref.id}>@ada lives</b>,
};

describe('a chip the host draws', () => {
  it('is inside the editor’s chip', async () => {
    await render(<RichTextEditor mode="comment" value={doc} mentions={provider} />);
    expect(chip()?.querySelector('b')?.textContent).toBe('@ada lives');
  });

  it('is the resolved label in an editor whose host draws none', async () => {
    await render(<RichTextEditor mode="comment" value={doc} mentions={plain} />);
    expect(chip()?.textContent).toBe('@ada');
  });

  it('is inside the read view’s chip, which says the fallback without one', async () => {
    await render(<DocView doc={doc} renderMention={(ref) => <i>{ref.kind}</i>} />);
    expect(chip()?.innerHTML).toBe('<i>user</i>');
    await render(<DocView doc={doc} />);
    expect(chip()?.textContent).toBe('Unknown user');
  });
});

describe('a chip made while typing', () => {
  it('is drawn after the change, not inside it, and stays when the text is fed back', async () => {
    // A real browser showed why: React's node view rendered inside the transaction, flushed the
    // saver's pending `value` and took the chip back out. jsdom doesn't reproduce that failure,
    // so this holds the outcome and that nothing renders synchronously.
    let drawn = 0;
    const counting: MentionProvider = {
      ...provider,
      findIssue: () => mention.id,
      render: (ref) => {
        drawn += 1;
        return <b data-live={ref.id} />;
      },
    };
    function Echo() {
      const [value, setValue] = useState<DocNodeJSON>({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'ENG-4' }] }],
      });
      return (
        <RichTextEditor
          ref={handle}
          mode="comment"
          value={value}
          onChange={(next) => {
            saved.push(next);
            setValue(next);
          }}
          mentions={counting}
          autofocus="end"
        />
      );
    }
    const handle = createRef<RichTextEditorHandle>();
    const saved: DocNodeJSON[] = [];
    await render(<Echo />);
    const view = viewOf(container);
    // As a browser runs it: `act` would hold back the flush that did the damage.
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', false);
    const at = view.state.doc.content.size - 1;
    view.someProp('handleTextInput', (handler) => handler(view, at, at, ' ', () => view.state.tr));
    expect(drawn).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 20));
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    expect(JSON.stringify(saved.at(-1))).toContain('"mention"');
    expect(chip()?.querySelector('b')).not.toBeNull();
  });
});
