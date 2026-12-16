import { describe, expect, it } from 'vitest';
import { pastedTitles } from './planning-helpers.js';

describe('pasted sub-issue titles (SPEC-030 §3)', () => {
  it('takes one title per line and skips empty lines', () => {
    expect(pastedTitles('Write the copy\n\n  Ship it  \r\n')).toEqual([
      'Write the copy',
      'Ship it',
    ]);
  });

  it('strips list markers and checkboxes', () => {
    expect(pastedTitles('- one\n* [x] two\n3. three\n4) [ ] four\n- \n• five')).toEqual([
      'one',
      'two',
      'three',
      'four',
      'five',
    ]);
  });

  it('leaves a title that merely starts with a number or a dash', () => {
    expect(pastedTitles('2026 roadmap\n-1 is a valid offset')).toEqual([
      '2026 roadmap',
      '-1 is a valid offset',
    ]);
  });
});
