// @vitest-environment jsdom
// PLAN-041 S3: typed identifiers become chips, and undo gives the text back (SPEC-041 AC-11).
import { afterEach, describe, expect, it } from 'vitest';
import { ISSUE, provider } from './support/mentions.js';
import { destroyAll, makeEditor, type Harness } from './support/web-editor.js';

afterEach(destroyAll);

/** Types `text` character by character, through the same hook a keystroke uses. */
function type({ editor }: Harness, text: string): void {
  for (const ch of text) {
    const { view } = editor;
    const { from, to } = view.state.selection;
    const insert = () => view.state.tr.insertText(ch, from, to);
    const handled = view.someProp('handleTextInput', (f) => f(view, from, to, ch, insert));
    if (handled !== true) view.dispatch(insert());
  }
}

const chip = { type: 'mention', attrs: { kind: 'issue', id: ISSUE } };
const content = (harness: Harness) => harness.json().content?.[0]?.content;

describe('typed identifiers', () => {
  it.each([' ', ',', '.'])('become a chip when %j follows, and undo restores the text', (end) => {
    const harness = makeEditor({ mentions: provider });
    type(harness, `See eng-42${end}`);
    expect(content(harness)).toEqual([
      { type: 'text', text: 'See ' },
      chip,
      { type: 'text', text: end },
    ]);
    harness.editor.commands.undo();
    expect(content(harness)).toEqual([{ type: 'text', text: `See eng-42${end}` }]);
  });

  it.each(['ENG-43 ', 'XENG-42 ', 'a/ENG-42 ', '`ENG-42 '])('stay text: %j', (text) => {
    const harness = makeEditor({ mentions: provider });
    type(harness, text);
    expect(JSON.stringify(harness.json())).not.toContain('mention');
  });

  it('stay text in a code block, and without a provider', () => {
    const code = makeEditor({ mentions: provider });
    code.editor.commands.setContent('<pre><code></code></pre>');
    code.editor.commands.focus('end');
    type(code, 'ENG-42 ');
    expect(JSON.stringify(code.json())).not.toContain('mention');
    const none = makeEditor();
    type(none, 'ENG-42 ');
    expect(content(none)).toEqual([{ type: 'text', text: 'ENG-42 ' }]);
  });
});
