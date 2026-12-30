/**
 * What plain text reads as a mention (SPEC-041 §4.3): `@handle` and `ENG-42` in Markdown input. The
 * server links what these find, and the Markdown serializer escapes it, so both use one rule.
 */
import { DISPLAY_NAME_MAX_LENGTH } from './display-name.js';
import { parseIssueRef } from './refs.js';

/**
 * Put before an `@` or an identifier that the Markdown escaped (`\\@ana`), so linking leaves it
 * alone, and removed afterwards. A noncharacter: text has no use for it.
 */
export const LITERAL_MARK = '\uFDD0';

/** What can't come before a mention: a letter, a digit, or what an address or a path is made of. */
const BOUNDARY = '(?<![\\p{L}\\p{N}_@./\\\\\\uFDD0-])';
const IDENTIFIER_BODY =
  '[A-Za-z][A-Za-z0-9]{0,9}-[0-9]{1,10}(?![\\p{L}\\p{N}_-]|[./][\\p{L}\\p{N}])';

const HANDLE = new RegExp(`${BOUNDARY}@([A-Za-z0-9][A-Za-z0-9._-]*)(?![\\p{L}\\p{N}_@-])`, 'gu');
const IDENTIFIER = new RegExp(`${BOUNDARY}${IDENTIFIER_BODY}`, 'gu');
/** A backslash that escapes an identifier: `\\ENG-42`, but not the one in `docs\\ENG-42`. */
const ESCAPED_IDENTIFIER = new RegExp(`${BOUNDARY}\\\\(?=${IDENTIFIER_BODY})`, 'uy');
/**
 * A bare address stays text (`linkify` is off), and nothing inside it is a mention. The lookbehind
 * starts it only where a run of scheme characters starts: otherwise a long word is rescanned from
 * every letter of it.
 */
const ADDRESS = /(?<![A-Za-z0-9+.-])[A-Za-z0-9+.-]+:\/\/\S+/g;
/** Sentence punctuation a full-length name can still be followed by (`@ana...`). */
const TRAILING_MAX = 3;

export interface PlainMention {
  /** UTF-16 offset of the `@` or of the identifier's first letter. */
  readonly start: number;
  readonly kind: 'user' | 'issue';
  /** The spellings it could be, longest first: `@ana.` is `ana.` or `ana`. */
  readonly options: readonly { readonly end: number; readonly key: string }[];
}

/**
 * The names a run after `@` could mean, longest first, never longer than a display name can be. A
 * run too long to be a name and its punctuation is none, so the work per `@` is bounded.
 */
function handleOptions(run: string, at: number): PlainMention['options'] {
  if (run.length > DISPLAY_NAME_MAX_LENGTH + TRAILING_MAX) return [];
  const options: { end: number; key: string }[] = [];
  for (let length = run.length; length > 0; length -= 1) {
    if (length <= DISPLAY_NAME_MAX_LENGTH) {
      options.push({ end: at + 1 + length, key: run.slice(0, length).toLowerCase() });
    }
    if (!'._-'.includes(run.charAt(length - 1))) break;
  }
  return options;
}

/** Everything in one block's text that could be a mention, in text order. Linear in the text. */
export function plainMentionsIn(text: string): PlainMention[] {
  const found: PlainMention[] = [];
  for (const match of text.matchAll(HANDLE)) {
    const options = handleOptions(match[1] ?? '', match.index);
    if (options.length > 0) found.push({ start: match.index, options, kind: 'user' });
  }
  for (const match of text.matchAll(IDENTIFIER)) {
    const ref = parseIssueRef(match[0]);
    if (ref?.by !== 'identifier') continue;
    const end = match.index + match[0].length;
    const key = `${ref.key}-${String(ref.number)}`;
    found.push({ start: match.index, options: [{ end, key }], kind: 'issue' });
  }
  found.sort((a, b) => a.start - b.start);
  // Both lists are in text order, so one pass over the addresses is enough.
  const addresses = Array.from(text.matchAll(ADDRESS), (m) => ({
    from: m.index,
    to: m.index + m[0].length,
  }));
  let next = 0;
  return found.filter((match) => {
    while ((addresses[next]?.to ?? Infinity) <= match.start) next += 1;
    const address = addresses[next];
    return address === undefined || match.start < address.from;
  });
}

/** Whether the backslash at `at` escapes an identifier, which Markdown alone would keep. */
export function escapesIdentifier(source: string, at: number): boolean {
  ESCAPED_IDENTIFIER.lastIndex = at;
  return ESCAPED_IDENTIFIER.test(source);
}
