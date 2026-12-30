// @vitest-environment jsdom
// PLAN-041 S3: pasted Surface addresses and chips (SPEC-041 §7; AC-11).
import { afterEach, describe, expect, it } from 'vitest';
import { mentionOfAddress } from '../src/mention/address.js';
import { ISSUE, PROJECT, provider } from './support/mentions.js';
import { destroyAll, makeEditor, type Harness } from './support/web-editor.js';

afterEach(destroyAll);

function paste({ editor }: Harness, data: Record<string, string>): void {
  const event = new Event('paste', { cancelable: true });
  Object.defineProperty(event, 'clipboardData', {
    value: { getData: (type: string) => data[type] ?? '', files: [] },
  });
  const handled = editor.view.someProp('handlePaste', (f) =>
    f(editor.view, event as ClipboardEvent, editor.state.selection.content()),
  );
  if (handled !== true) editor.view.pasteText(data['text/plain'] ?? '', event as ClipboardEvent);
}

const origin = () => window.location.origin;
const content = (harness: Harness) => harness.json().content?.[0]?.content;

describe('mentionOfAddress', () => {
  const at = 'https://surface.test';
  it('reads an issue or a project address the provider holds', () => {
    expect(mentionOfAddress(`${at}/issue/eng-42/fix-login`, at, provider)).toEqual({
      kind: 'issue',
      id: ISSUE,
    });
    expect(mentionOfAddress(`${at}/project/${PROJECT}`, at, provider)).toEqual({
      kind: 'project',
      id: PROJECT,
    });
  });

  it.each([
    `${at}/issue/ENG-43`,
    `${at}/project/${ISSUE.replace('7c', '7f')}`,
    `${at}/issue/ENG-42#comment`,
    `${at}/settings`,
    'https://elsewhere.test/issue/ENG-42',
    `see ${at}/issue/ENG-42`,
  ])('leaves %s alone', (address) => {
    expect(mentionOfAddress(address, at, provider)).toBeNull();
  });
});

describe('pasting', () => {
  it('makes a lone issue address a chip, and undo restores the address', () => {
    const harness = makeEditor({ mentions: provider });
    const address = `${origin()}/issue/ENG-42`;
    paste(harness, { 'text/plain': address });
    expect(content(harness)).toEqual([{ type: 'mention', attrs: { kind: 'issue', id: ISSUE } }]);
    harness.editor.commands.undo();
    expect(content(harness)).toEqual([{ type: 'text', text: address }]);
  });

  it('keeps a selection as a link', () => {
    const harness = makeEditor({ mentions: provider });
    harness.editor.commands.insertContent('here');
    harness.editor.commands.setTextSelection({ from: 1, to: 5 });
    paste(harness, { 'text/plain': `${origin()}/issue/ENG-42` });
    expect(JSON.stringify(harness.json())).toContain('"link"');
    expect(JSON.stringify(harness.json())).not.toContain('mention');
  });

  it('keeps a mention copied from a Surface editor', () => {
    const harness = makeEditor({ mentions: provider });
    harness.editor.view.pasteHTML(
      `<p><span data-type="mention" data-kind="issue" data-id="${ISSUE}">ENG-42 Fix login</span></p>`,
      Object.assign(new Event('paste'), {
        clipboardData: { getData: () => '', files: [] },
      }) as unknown as ClipboardEvent,
    );
    expect(content(harness)).toEqual([{ type: 'mention', attrs: { kind: 'issue', id: ISSUE } }]);
  });
});
