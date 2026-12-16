// SPEC-030 §3 "Paste a list": markers and checkboxes are stripped, empty lines skipped.
import { describe, expect, it } from 'vitest';
import { parsePastedLines } from './pasted-lines.js';

describe('parsePastedLines', () => {
  it.each([
    ['plain', 'Write docs', 'Write docs'],
    ['dash', '- Write docs', 'Write docs'],
    ['star', '*   Write docs', 'Write docs'],
    ['plus', '+ Write docs', 'Write docs'],
    ['bullet', '• Write docs', 'Write docs'],
    ['number and dot', '12. Write docs', 'Write docs'],
    ['number and paren', '3) Write docs', 'Write docs'],
    ['open checkbox', '- [ ] Write docs', 'Write docs'],
    ['checked checkbox', '* [x] Write docs', 'Write docs'],
    ['checkbox alone', '[X] Write docs', 'Write docs'],
    ['box character', '☐ Write docs', 'Write docs'],
    ['indented', '    - Write docs', 'Write docs'],
    ['a number that is no marker', '2026 roadmap', '2026 roadmap'],
    ['a version', '1.5 release notes', '1.5 release notes'],
    ['a dash in a word', '-fix flag parsing', '-fix flag parsing'],
    ['a link label', '[docs] rewrite', '[docs] rewrite'],
  ])('reads %s', (_case, input, title) => {
    expect(parsePastedLines(input)).toEqual([{ line: 1, title }]);
  });

  it('skips empty lines and lines that are only a marker, and keeps the line numbers', () => {
    expect(parsePastedLines('one\n\n- \r\n- [ ]\ntwo\rthree')).toEqual([
      { line: 1, title: 'one' },
      { line: 5, title: 'two' },
      { line: 6, title: 'three' },
    ]);
  });

  it('gives nothing for blank text', () => {
    expect(parsePastedLines('  \n\t\n')).toEqual([]);
  });
});
