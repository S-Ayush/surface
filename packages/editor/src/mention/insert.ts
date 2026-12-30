/** Putting a chip into the document (SPEC-041 §7). */
import type { MentionRef } from '@surface/domain';
import type { Editor } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import { TextSelection } from '@tiptap/pm/state';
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
