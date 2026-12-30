// @vitest-environment jsdom
// PLAN-041 S3: a line with a chip keeps its words when it becomes a code block (SPEC-041 §4.1).
import { afterEach, describe, expect, it } from 'vitest';
import { slashItems } from '../src/slash.js';
import { ANA, ISSUE, provider } from './support/mentions.js';
import { docOf, destroyAll, makeEditor, press, type, type Harness } from './support/web-editor.js';

afterEach(destroyAll);

const chip = (kind: string, id: string) => ({ type: 'mention', attrs: { kind, id } });
const line = {
  type: 'paragraph',
  content: [
    { type: 'text', text: 'ask ' },
    chip('user', ANA),
    { type: 'text', text: ' about ' },
    chip('issue', ISSUE),
  ],
};

const editorWith = () => makeEditor({ mentions: provider, content: docOf(line) });
/** What the provider shows for the two chips, read before anything changes. */
const shown = (harness: Harness) => harness.editor.getText();

const onlyBlock = (harness: Harness) => harness.json().content?.[0];

describe('a chip and a code block', () => {
  it('keeps the labels through /code', () => {
    const harness = editorWith();
    const words = shown(harness);
    harness.editor.commands.setTextSelection(1);
    const item = slashItems('code').find((i) => i.id === 'code');
    if (item?.kind !== 'block') throw new Error('no code entry');
    item.run(harness.editor);
    expect(onlyBlock(harness)).toMatchObject({
      type: 'codeBlock',
      content: [{ type: 'text', text: words }],
    });
    expect(words).toContain('@');
  });

  it('keeps the labels through the shortcut', () => {
    const harness = editorWith();
    const words = shown(harness);
    harness.editor.commands.setTextSelection(1);
    press(harness.editor, { key: '\\', code: 'Backslash', ctrl: true, shift: true });
    expect(onlyBlock(harness)).toMatchObject({
      type: 'codeBlock',
      content: [{ type: 'text', text: words }],
    });
  });

  it('keeps the labels when a fence is typed before them', () => {
    const harness = editorWith();
    const words = shown(harness);
    harness.editor.commands.setTextSelection(1);
    type(harness.editor, '``` ');
    expect(onlyBlock(harness)).toMatchObject({
      type: 'codeBlock',
      content: [{ type: 'text', text: words }],
    });
  });

  it('keeps the labels when Backspace joins the line onto a code block', () => {
    const harness = makeEditor({
      mentions: provider,
      content: docOf({ type: 'codeBlock', content: [{ type: 'text', text: 'x ' }] }, line),
    });
    harness.editor.commands.setTextSelection(5);
    press(harness.editor, { key: 'Backspace' });
    const code = onlyBlock(harness);
    expect(code?.type).toBe('codeBlock');
    expect(JSON.stringify(code)).toContain('about ');
    expect(JSON.stringify(code)).toContain('@');
  });

  it('pastes into a code block as text', () => {
    const harness = makeEditor({
      mentions: provider,
      content: docOf({ type: 'codeBlock' }),
    });
    harness.editor.commands.setTextSelection(1);
    // What a copy of a chip puts on the clipboard: the label as text, the ids as HTML.
    const data: Readonly<Record<string, string>> = {
      'text/plain': 'ask @ana',
      'text/html': `<p>ask <span data-type="mention" data-kind="user" data-id="${ANA}">@ana</span></p>`,
    };
    const event = new Event('paste', { cancelable: true });
    Object.defineProperty(event, 'clipboardData', {
      value: { getData: (type: string) => data[type] ?? '', files: [] },
    });
    harness.editor.view.dom.dispatchEvent(event);
    expect(harness.editor.getText()).toContain('@ana');
    expect(JSON.stringify(harness.json())).not.toContain('"mention"');
  });
});
