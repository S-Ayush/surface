/** The `@` list's content (SPEC-041 §7): its trigger, sections and limits. */
import type { MentionKind } from '@surface/domain';
import type { EditorState } from '@tiptap/pm/state';
import type { SuggestionMatch } from '../suggestion.js';
import type { MentionCandidate } from './provider.js';

/** Rows per section, and people alone before anything is typed. */
export const MENTION_SECTION_SIZE = 5;

export const MENTION_SECTIONS: readonly { readonly kind: MentionKind; readonly title: string }[] = [
  { kind: 'user', title: 'People' },
  { kind: 'issue', title: 'Issues' },
  { kind: 'project', title: 'Projects' },
  { kind: 'document', title: 'Documents' },
];

/** The candidates to list, section by section. */
export function arrangeCandidates(
  candidates: readonly MentionCandidate[],
  query: string,
): MentionCandidate[] {
  return MENTION_SECTIONS.filter(({ kind }) => query !== '' || kind === 'user').flatMap(
    ({ kind }) => candidates.filter((c) => c.kind === kind).slice(0, MENTION_SECTION_SIZE),
  );
}

/**
 * `@` at the start of a word, then the query, up to the cursor. The query may hold spaces, for a
 * full name or a title: the list stays while something matches and closes when nothing does
 * (§7). It can't start with one.
 */
const TRIGGER = /(?<![\p{L}\p{N}_@./\\-])@((?:[^\s@￼][^@￼]{0,63})?)$/u;
/** The `@`, the longest query and the character before. */
const TRIGGER_REACH = 66;

export function matchMentionTrigger(state: EditorState): SuggestionMatch | null {
  const { selection } = state;
  const { $from } = selection;
  if (!selection.empty || !$from.parent.isTextblock || $from.parent.type.spec.code === true) {
    return null;
  }
  if ($from.marks().some((mark) => mark.type.name === 'code' || mark.type.name === 'link')) {
    return null;
  }
  const before = $from.parent.textBetween(
    Math.max(0, $from.parentOffset - TRIGGER_REACH),
    $from.parentOffset,
    undefined,
    '￼',
  );
  const match = TRIGGER.exec(before);
  if (match === null) return null;
  const query = match[1] ?? '';
  return { from: $from.pos - query.length - 1, to: $from.pos, query };
}
