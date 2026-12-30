/** Putting a chip into the document (SPEC-041 §7). */
import type { MentionRef } from '@surface/domain';
import type { Editor } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import { TextSelection, type Transaction } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import type { SuggestionMatch } from '../suggestion.js';

/** The picked entry replaces `@query`, followed by a space to keep typing. */
export function applyMention(editor: Editor, match: SuggestionMatch, mention: MentionRef): void {
  const { state, view } = editor;
  const type = state.schema.nodes['mention'];
  if (type === undefined) return;
  const next = state.doc.textBetween(match.to, Math.min(match.to + 1, state.doc.content.size));
  const tr = state.tr.replaceWith(match.from, match.to, type.create({ ...mention }));
  if (next !== ' ') tr.insertText(' ', match.from + 1);
  // The cursor lands after the space.
  tr.setSelection(TextSelection.create(tr.doc, match.from + 2));
  view.dispatch(tr.scrollIntoView());
  view.focus();
}

/**
 * Turns text already in the document into a chip, as its own step of the history, so one undo
 * gives the text back (AC-11).
 */
export function replaceWithMention(
  view: EditorView,
  from: number,
  to: number,
  mention: MentionRef,
): void {
  const type = view.state.schema.nodes['mention'];
  if (type === undefined) return;
  view.dispatch(closeHistory(view.state.tr).replaceWith(from, to, type.create({ ...mention })));
}

/**
 * Every chip in a textblock between `from` and `to` becomes the text it shows this viewer. A code
 * block can't hold a chip (SPEC-041 §4.1), and ProseMirror would delete it on the way in.
 */
export function chipsToText(tr: Transaction, from: number, to: number): Transaction {
  const chips: { readonly pos: number; readonly text: string }[] = [];
  tr.doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isTextblock) return true;
    node.forEach((child, offset) => {
      if (child.type.name !== 'mention') return;
      // TipTap keeps the node's `renderText` on the spec: the label on screen.
      const toText: unknown = child.type.spec['toText'];
      const text: unknown =
        typeof toText === 'function' ? Reflect.apply(toText, undefined, [{ node: child }]) : '';
      chips.push({ pos: pos + 1 + offset, text: typeof text === 'string' ? text : '' });
    });
    return false;
  });
  // From the end, so earlier positions stay true.
  for (const { pos, text } of chips.reverse()) {
    if (text === '') tr.delete(pos, pos + 1);
    else tr.replaceWith(pos, pos + 1, tr.doc.type.schema.text(text));
  }
  return tr;
}

/** Turns the selected block, or blocks, into a code block without losing what chips say. */
export function toCodeBlock(editor: Editor): void {
  if (!editor.can().setNode('codeBlock')) return;
  editor
    .chain()
    .command(({ tr }) => {
      chipsToText(tr, tr.selection.from, tr.selection.to);
      return true;
    })
    .setNode('codeBlock')
    .run();
}
