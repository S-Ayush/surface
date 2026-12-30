// PLAN-041 S2: plain text that would read as a mention survives Markdown (SPEC-041 §4.3).
import { propertyParameters } from '@surface/config/properties';
import { LITERAL_MARK, type DocNodeJSON } from '@surface/domain';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { docToMarkdown, markdownToDoc, normalize } from '../src/schema/index.js';

const doc = (...content: DocNodeJSON[]): DocNodeJSON => ({
  type: 'doc',
  content: [{ type: 'paragraph', content }],
});
const text = (value: string, ...marks: string[]): DocNodeJSON => ({
  type: 'text',
  text: value,
  ...(marks.length > 0 ? { marks: marks.map((type) => ({ type })) } : {}),
});

describe('plain text that looks like a mention', () => {
  it.each([
    ['ask @ana', 'ask \\@ana'],
    ['(@ana, eng-42)', '(\\@ana, eng-42)'],
    ['a\\ENG-42 and \\@ana', 'a\\\\ENG-42 and \\\\@ana'],
  ])('is escaped out and read back: %j', (plain, markdown) => {
    expect(docToMarkdown(doc(text(plain)))).toBe(markdown);
    expect(markdownToDoc(markdown)).toEqual(doc(text(plain)));
  });

  it.each(['UTF-8', 'SHA-256', 'see ENG-42.'])(
    'writes an identifier-shaped word as typed: %j',
    (plain) => {
      expect(docToMarkdown(doc(text(plain)))).toBe(plain);
      expect(markdownToDoc(plain)).toEqual(doc(text(plain)));
    },
  );

  it('reads an escaped identifier as the text alone, as Markdown input may send it', () => {
    expect(markdownToDoc('see \\ENG-42')).toEqual(doc(text('see ENG-42')));
  });

  it.each(['ana@example.com', 'x@ana', 'path/ENG-42', 'ENG-42-fix', 'https://x.dev/@ana'])(
    'is left alone where it would not link: %j',
    (plain) => {
      expect(docToMarkdown(doc(text(plain)))).toBe(plain);
    },
  );

  it('is left alone in code', () => {
    expect(docToMarkdown(doc(text('@ana ENG-42', 'code')))).toBe('`@ana ENG-42`');
    expect(markdownToDoc('`\\@ana \\ENG-42`')).toEqual(doc(text('\\@ana \\ENG-42', 'code')));
  });

  it('keeps an identifier split by formatting', () => {
    const split = doc(text('E'), text('NG-42', 'bold'));
    expect(markdownToDoc(docToMarkdown(split))).toEqual(split);
  });

  it('keeps a backslash that escapes nothing', () => {
    expect(markdownToDoc('C:\\Temp and docs\\AB-1')).toEqual(doc(text('C:\\Temp and docs\\AB-1')));
  });

  it('leaves a mark for linking only when asked', () => {
    expect(markdownToDoc('\\@ana \\ENG-42', { literalMark: true })).toEqual(
      doc(text(`${LITERAL_MARK}@ana ${LITERAL_MARK}ENG-42`)),
    );
  });
});

/** As the server's linking leaves it: the marks gone, text with equal formatting joined again. */
const unmarked = (node: DocNodeJSON): DocNodeJSON =>
  JSON.parse(JSON.stringify(node).replaceAll(LITERAL_MARK, '')) as DocNodeJSON;

describe('the escape mark and formatting', () => {
  it.each(['**(**\\@ana', '*(*\\@ana', '~~(~~\\@ana', '**(**\\ENG-42', 'x **a.**\\@ana'])(
    'keeps the formatting beside an escaped mention while linking reads it: %j',
    (markdown) => {
      expect(unmarked(markdownToDoc(markdown, { literalMark: true }))).toEqual(
        markdownToDoc(markdown),
      );
    },
  );
});

describe('escaped and plain mentions in one block', () => {
  it.each(['\\@ana @ana', '@ana \\@ana', '\\ENG-42 @ana', '# \\@ana @ana', '**\\@ana** *@ana*'])(
    'marks only the escaped one: %j',
    (markdown) => {
      const read = markdownToDoc(markdown, { literalMark: true });
      expect(unmarked(read)).toEqual(markdownToDoc(markdown));
      expect(JSON.stringify(read).split(LITERAL_MARK)).toHaveLength(2);
    },
  );

  it('reads any mix as it reads without the marks', () => {
    const part = fc.constantFrom('@ana', '\\@ana', 'ENG-42', '\\ENG-42', ' ', '**', '*', '(', 'x');
    fc.assert(
      fc.property(fc.array(part, { minLength: 1, maxLength: 10 }), (parts) => {
        const markdown = parts.join('');
        expect(unmarked(markdownToDoc(markdown, { literalMark: true }))).toEqual(
          markdownToDoc(markdown),
        );
      }),
      propertyParameters({ seed: 20261231, numRuns: 20000 }),
    );
  });
});

describe('round trip over mention-like text (SPEC-041 §4.3)', () => {
  const part = fc.constantFrom(...'@EeNn4- .\\/_*()![]:#&\n'.split(''), 'ENG-4', '@an');
  const run = fc.record({
    value: fc.array(part, { minLength: 1, maxLength: 8 }).map((parts) => parts.join('')),
    marks: fc.constantFrom([], ['bold'], ['italic'], ['strike'], ['code'], ['bold', 'italic']),
  });
  const content = fc
    .array(run, { minLength: 1, maxLength: 4 })
    .map((runs) => runs.map(({ value, marks }) => text(value.replaceAll('\n', ' '), ...marks)));

  it('keeps every document, written and read again', () => {
    fc.assert(
      fc.property(content, (nodes) => {
        const source = normalize(doc(...nodes));
        const markdown = docToMarkdown(source);
        expect(markdownToDoc(markdown)).toEqual(source);
        // The same document on the path linking reads, formatting included.
        expect(unmarked(markdownToDoc(markdown, { literalMark: true }))).toEqual(source);
      }),
      propertyParameters({ seed: 20261230, numRuns: 20000 }),
    );
  });
});
