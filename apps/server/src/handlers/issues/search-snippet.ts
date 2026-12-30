/**
 * Snippets and highlights (SPEC-023 §6, PLAN-023 S8). Postgres marks the matched words with
 * `ts_headline`, so what is highlighted is what matched; the marks become ranges here and the
 * output is plain text, never HTML.
 *
 * `ts_headline` replaces anything it parses as a tag with a space, so `<` and `&` are swapped for
 * private-use characters first and back afterwards (E18). The swap is one character for one, and
 * the marker characters are blanked in the source, so text can't forge a highlight.
 */
import { normalizeWithMap } from '@surface/domain';

const START = '\uE000';
const STOP = '\uE001';
const LESS = '\uE002';
const AMP = '\uE003';

/** `translate(source, from, to)`: the two marks and the two stand-ins become spaces. */
export const HEADLINE_FROM = `<&${START}${STOP}${LESS}${AMP}`;
export const HEADLINE_TO = `${LESS}${AMP}    `;

const DELIMITERS = `StartSel=${START}, StopSel=${STOP}`;
export const SNIPPET_OPTIONS = `${DELIMITERS}, MaxFragments=1, MaxWords=30, MinWords=12`;
export const TITLE_OPTIONS = `${DELIMITERS}, HighlightAll=true`;

/** The longest snippet, in UTF-16 units. */
export const SNIPPET_MAX_LENGTH = 240;
/** How much of it may come before the first highlight. */
const LEAD = 60;

export interface Highlighted {
  readonly text: string;
  readonly highlights: [number, number][];
}

export function parseHeadline(headline: string): Highlighted {
  let text = '';
  const highlights: [number, number][] = [];
  let open: number | undefined;
  for (const char of headline) {
    if (char === START) open = text.length;
    else if (char === STOP) {
      if (open !== undefined && text.length > open) highlights.push([open, text.length]);
      open = undefined;
    } else if (char === LESS) text += '<';
    else if (char === AMP) text += '&';
    else if (char === '\n' || char === '\r' || char === '\t') text += ' ';
    else text += char;
  }
  return { text, highlights };
}

const isLowSurrogate = (text: string, at: number): boolean => {
  const code = text.charCodeAt(at);
  return code >= 0xdc00 && code <= 0xdfff;
};

/** A headline as a snippet of bounded length that keeps its first highlight in view. */
export function snippetOf(headline: string): Highlighted {
  const { text, highlights } = parseHeadline(headline);
  if (text.length <= SNIPPET_MAX_LENGTH) return { text, highlights };
  const first = highlights[0]?.[0] ?? 0;
  let start = Math.max(0, Math.min(first - LEAD, text.length - SNIPPET_MAX_LENGTH));
  if (isLowSurrogate(text, start)) start += 1;
  let end = Math.min(text.length, start + SNIPPET_MAX_LENGTH);
  if (end < text.length && isLowSurrogate(text, end)) end -= 1;
  return {
    text: text.slice(start, end),
    highlights: highlights
      .filter(([from, to]) => to > start && from < end)
      .map(([from, to]) => [Math.max(from, start) - start, Math.min(to, end) - start]),
  };
}

/** Ranges from a headline of the NFC title, moved back onto the title as saved (D34). */
export function titleHighlightsOf(title: string, headline: string): [number, number][] {
  const { highlights } = parseHeadline(headline);
  const map = normalizeWithMap(title);
  return highlights.map(([from, to]) => [map.toOriginal(from), map.toOriginal(to, 'end')]);
}
