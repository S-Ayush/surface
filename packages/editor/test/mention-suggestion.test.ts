// @vitest-environment jsdom
// PLAN-041 S3: the `@` list (SPEC-041 §7; AC-1) and the keys around a chip.
import { afterEach, describe, expect, it } from 'vitest';
import { arrangeCandidates } from '../src/mention/list.js';
import type { MentionCandidate, MentionProvider } from '../src/mention/provider.js';
import { isSuggestionOpen } from '../src/suggestion.js';
import { ANA, ISSUE, PROJECT, provider } from './support/mentions.js';
import { destroyAll, makeEditor, press, type Harness } from './support/web-editor.js';

afterEach(destroyAll);

function typed(text: string, mode: 'comment' | 'description' = 'comment'): Harness {
  const harness = makeEditor({ mentions: provider, mode });
  harness.editor.commands.focus('end');
  harness.editor.commands.insertContent({ type: 'text', text });
  return harness;
}

const ids = (harness: Harness) => harness.mentionList()?.items.map((item) => item.id) ?? [];
const paragraph = (harness: Harness) => harness.json().content?.[0]?.content;

describe('the @ list', () => {
  it('offers people alone right after @, then every kind in section order', () => {
    expect(ids(typed('@'))).toEqual([ANA]);
    expect(ids(typed('Ask @a'))).toEqual([ANA, PROJECT]);
    expect(ids(typed('@o'))).toEqual([ISSUE, PROJECT]);
  });

  it('keeps at most five of a section', () => {
    const many: MentionCandidate[] = Array.from({ length: 9 }, (_, i) => ({
      kind: i < 7 ? 'issue' : 'user',
      id: String(i),
      label: 'x',
    }));
    expect(arrangeCandidates(many, 'x')).toHaveLength(7);
    expect(arrangeCandidates(many, '')).toHaveLength(2);
  });

  it.each(['a@ana', 'x @nobody', '@ ana', '@ana can you look'])('is closed for %j', (text) => {
    expect(isSuggestionOpen(typed(text).editor)).toBe(false);
  });

  it.each([
    ['@Ana Ru', ANA],
    ['@Fix log', ISSUE],
  ])('stays open over the space in %j while something matches', (text, id) => {
    const harness = typed(text);
    expect(ids(harness)).toEqual([id]);
    press(harness.editor, { key: 'Enter' });
    expect(paragraph(harness)?.[0]?.attrs).toMatchObject({ id });
    expect(paragraph(harness)).toHaveLength(2);
  });

  it.each(['Enter', 'Tab'])(
    'does not pick an entry of the earlier query with %s while the new one is searched',
    async (key) => {
      const answers: (() => void)[] = [];
      const slow: MentionProvider = {
        ...provider,
        search: (query) =>
          new Promise((resolve) => {
            answers.push(() => {
              void Promise.resolve(provider.search(query)).then(resolve);
            });
          }),
      };
      // Twice: the editor's late focus transaction may ask again while the list is still empty.
      const answer = async () => {
        for (let turn = 0; turn < 2; turn += 1) {
          await new Promise((resolve) => setTimeout(resolve, 20));
          answers.splice(0).forEach((send) => send());
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
      };
      const harness = makeEditor({ mentions: slow, mode: 'comment' });
      harness.editor.commands.focus('end');
      harness.editor.commands.insertContent({ type: 'text', text: '@a' });
      await answer();
      expect(ids(harness)).toEqual([ANA, PROJECT]);

      harness.editor.commands.insertContent({ type: 'text', text: 'n' });
      expect(press(harness.editor, { key }).defaultPrevented).toBe(true);
      expect(paragraph(harness)).toEqual([{ type: 'text', text: '@an' }]);
      expect(harness.submit).not.toHaveBeenCalled();

      await answer();
      press(harness.editor, { key });
      expect(paragraph(harness)?.[0]?.type).toBe('mention');
    },
  );

  it('picks by the arrow keys and Enter without sending the comment', () => {
    const harness = typed('@a');
    press(harness.editor, { key: 'ArrowDown' });
    press(harness.editor, { key: 'Enter' });
    expect(paragraph(harness)).toEqual([
      { type: 'mention', attrs: { kind: 'project', id: PROJECT } },
      { type: 'text', text: ' ' },
    ]);
    expect(harness.submit).not.toHaveBeenCalled();
    expect(isSuggestionOpen(harness.editor)).toBe(false);
  });

  it('picks with Tab in a description, and closes on Escape', () => {
    const picked = typed('@an', 'description');
    press(picked.editor, { key: 'Tab' });
    expect(paragraph(picked)?.[0]).toEqual({
      type: 'mention',
      attrs: { kind: 'user', id: ANA },
    });
    const dismissed = typed('@an');
    press(dismissed.editor, { key: 'Escape' });
    expect(isSuggestionOpen(dismissed.editor)).toBe(false);
    expect(paragraph(dismissed)).toEqual([{ type: 'text', text: '@an' }]);
  });

  it('never opens in code, or without a provider', () => {
    const code = makeEditor({ mentions: provider });
    code.editor.commands.setContent('<pre><code></code></pre>');
    code.editor.commands.focus('end');
    code.editor.commands.insertContent({ type: 'text', text: '@a' });
    expect(isSuggestionOpen(code.editor)).toBe(false);
    const none = makeEditor();
    none.editor.commands.insertContent({ type: 'text', text: '@a' });
    expect(isSuggestionOpen(none.editor)).toBe(false);
  });
});

describe('a chip', () => {
  const chip = { type: 'mention', attrs: { kind: 'user', id: ANA } };
  const withChip = () =>
    makeEditor({
      mentions: provider,
      content: { type: 'doc', content: [{ type: 'paragraph', content: [chip] }] },
    });

  it('shows what the provider says, and copies it as text and HTML with its kind and id', () => {
    const { editor } = withChip();
    expect(editor.view.dom.textContent).toBe('@ana');
    expect(editor.getHTML()).toContain(`data-kind="user" data-id="${ANA}">@ana</span>`);
    expect(editor.getText()).toBe('@ana');
  });

  it('is deleted whole by one Backspace', () => {
    const harness = withChip();
    harness.editor.commands.focus('end');
    press(harness.editor, { key: 'Backspace' });
    expect(paragraph(harness)).toBeUndefined();
  });

  it('takes no marks', () => {
    const harness = withChip();
    harness.editor.chain().selectAll().setMark('bold').run();
    expect(paragraph(harness)).toEqual([chip]);
  });
});
