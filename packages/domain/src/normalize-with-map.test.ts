// PLAN-023 S5, SPEC-023 §4.3 (D34): highlight ranges computed on NFC text point at the saved text.
import { describe, expect, it } from 'vitest';
import { normalizeWithMap } from './search-query.js';

describe('normalizeWithMap', () => {
  it('returns the NFC text', () => {
    expect(normalizeWithMap('cafe\u0301').text).toBe('caf\u00e9');
  });

  it('maps ranges of an NFD text onto the original characters', () => {
    const original = 'Un cafe\u0301 noir';
    const { text, toOriginal } = normalizeWithMap(original);
    const start = text.indexOf('caf\u00e9');
    const end = start + 'caf\u00e9'.length;
    expect(original.slice(toOriginal(start, 'start'), toOriginal(end, 'end'))).toBe('cafe\u0301');
    const noir = text.indexOf('noir');
    expect(original.slice(toOriginal(noir), toOriginal(noir + 4, 'end'))).toBe('noir');
  });

  it('keeps a range that ends before a decomposed letter off its mark', () => {
    const original = 'e\u0301e\u0301';
    const { toOriginal } = normalizeWithMap(original);
    expect(toOriginal(1, 'end')).toBe(2);
    expect(toOriginal(1, 'start')).toBe(2);
    expect(toOriginal(2, 'end')).toBe(4);
  });

  it('is the identity for text that is already NFC', () => {
    const original = 'caf\u00e9 login \u{1d54f}';
    const { text, toOriginal } = normalizeWithMap(original);
    expect(text).toBe(original);
    for (let i = 0; i <= original.length; i += 1) expect(toOriginal(i)).toBe(i);
  });

  it('maps a composed Hangul syllable back to its jamo', () => {
    const original = '\u1112\u1161\u11ab x';
    const { text, toOriginal } = normalizeWithMap(original);
    expect(text).toBe('\ud55c x');
    expect(toOriginal(0)).toBe(0);
    expect(toOriginal(1, 'end')).toBe(3);
    expect(original.slice(toOriginal(2), toOriginal(3, 'end'))).toBe('x');
  });

  it('clamps offsets outside the text', () => {
    const { toOriginal } = normalizeWithMap('cafe\u0301');
    expect(toOriginal(-3)).toBe(0);
    expect(toOriginal(99)).toBe(5);
  });
});
