// PLAN-023 S5, SPEC-023 §3.3 (D30) and §4.1: the device's typo rule.
import { describe, expect, it } from 'vitest';
import { allowedEdits, levenshtein, TYPO_EDIT_LIMITS } from './search-typo-rule.js';

describe('the device typo rule', () => {
  it('allows no edit below 4 letters and digits, one from 4, two from 8', () => {
    expect(TYPO_EDIT_LIMITS).toEqual([
      { minLength: 4, edits: 1 },
      { minLength: 8, edits: 2 },
    ]);
    expect(allowedEdits('api')).toBe(0);
    expect(allowedEdits('page')).toBe(1);
    expect(allowedEdits('redirect')).toBe(2);
    expect(allowedEdits('redirec')).toBe(1);
  });

  it('counts letters and digits, not marks or punctuation', () => {
    expect(allowedEdits('cafe\u0301')).toBe(1);
    expect(allowedEdits('a-b')).toBe(0);
    expect(allowedEdits('ab-cd')).toBe(1);
  });

  it('counts a swap as two edits', () => {
    expect(levenshtein('redirect', 'redriect')).toBe(2);
    expect(levenshtein('redirect', 'redirect')).toBe(0);
    expect(levenshtein('redirect', 'redirec')).toBe(1);
    expect(levenshtein('', 'abc')).toBe(3);
  });

  it('compares the NFC forms, so one decomposed letter is not two edits', () => {
    expect(levenshtein('cafe\u0301', 'caf\u00e9')).toBe(0);
    expect(levenshtein('cafe\u0301', 'cafe')).toBe(1);
    expect(levenshtein('kitten', 'sitting')).toBe(3);
  });
});
