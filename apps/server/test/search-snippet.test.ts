// PLAN-023 S8: headlines become plain text and ranges (SPEC-023 §6, E18).
import { describe, expect, it } from 'vitest';
import {
  HEADLINE_FROM,
  HEADLINE_TO,
  parseHeadline,
  SNIPPET_MAX_LENGTH,
  snippetOf,
  titleHighlightsOf,
} from '../src/handlers/issues/search-snippet.js';

const mark = (word: string) => `\uE000${word}\uE001`;

describe('search snippets', () => {
  it('turns marks into ranges over plain text, restoring < and &', () => {
    const out = parseHeadline(`\uE002script> \uE003 ${mark('login')}\nnow`);
    expect(out.text).toBe('<script> & login now');
    expect(out.highlights).toEqual([[11, 16]]);
  });

  it('blanks marker characters in the source, one for one', () => {
    expect([...HEADLINE_TO]).toHaveLength([...HEADLINE_FROM].length);
    for (const char of ['\uE000', '\uE001', '\uE002', '\uE003']) {
      expect(HEADLINE_TO[HEADLINE_FROM.indexOf(char)]).toBe(' ');
    }
  });

  it('bounds the length and keeps the first highlight in view', () => {
    const out = snippetOf(`${'a'.repeat(500)} ${mark('needle')} ${'b'.repeat(500)}`);
    expect(out.text.length).toBeLessThanOrEqual(SNIPPET_MAX_LENGTH);
    const [from, to] = out.highlights[0] ?? [0, 0];
    expect(out.text.slice(from, to)).toBe('needle');
  });

  it('maps title ranges back onto a decomposed title', () => {
    const title = 'Cafe\u0301 login';
    const [first] = titleHighlightsOf(title, `Caf\u00e9 ${mark('login')}`);
    expect(title.slice(first?.[0], first?.[1])).toBe('login');
  });
});
