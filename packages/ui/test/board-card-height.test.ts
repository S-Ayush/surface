// SPEC-020 §4.5, AC-24: card height is a pure function of the card's data.
import { describe, expect, it } from 'vitest';
import {
  CARD_MAX_HEIGHT,
  CARD_MIN_HEIGHT,
  cardHeight,
  chipRowCount,
  wrapLines,
  type ChipSpec,
} from '../src/board-card-height.js';

const chips = (...kinds: ChipSpec['kind'][]): ChipSpec[] =>
  kinds.map((kind) => (kind === 'label' ? { kind, name: 'Bug' } : { kind }));

describe('wrapLines', () => {
  it('counts an empty or blank title as one line', () => {
    expect(wrapLines('', 36)).toBe(1);
    expect(wrapLines('   ', 36)).toBe(1);
  });

  it('wraps greedily at word boundaries', () => {
    expect(wrapLines('aaaa bbbb', 9)).toBe(1);
    expect(wrapLines('aaaa bbbb', 8)).toBe(2);
    expect(wrapLines('aaaa bbbb cccc', 9)).toBe(2);
  });

  it('breaks a word longer than a line at the limit', () => {
    expect(wrapLines('a'.repeat(36), 36)).toBe(1);
    expect(wrapLines('a'.repeat(37), 36)).toBe(2);
    expect(wrapLines('a'.repeat(100), 36)).toBe(3);
    // A broken word's tail shares its last line with the next word that fits.
    expect(wrapLines(`${'a'.repeat(40)} bb`, 36)).toBe(2);
  });

  it('counts code points, so an emoji is one character', () => {
    expect(wrapLines('😀'.repeat(36), 36)).toBe(1);
    expect(wrapLines('😀'.repeat(37), 36)).toBe(2);
  });
});

describe('cardHeight', () => {
  it('is the 72 px minimum for a short title and no chips', () => {
    expect(cardHeight({ title: 'Short', chips: [] })).toBe(72);
    expect(cardHeight({ title: '', chips: [] })).toBe(72);
  });

  it('adds one title line and one chip row', () => {
    // 24 + 16 + 4 + 20 + 8 + 20 = 92
    expect(cardHeight({ title: 'Short', chips: chips('status') })).toBe(92);
    // two title lines: 24 + 16 + 4 + 40 = 84
    expect(cardHeight({ title: 'word '.repeat(12), chips: [] })).toBe(84);
  });

  it('is 132 with two title lines and two chip rows', () => {
    const wide = chips('status', 'priority', 'label', 'label', 'estimate', 'due', 'created');
    expect(chipRowCount(wide)).toBe(2);
    expect(cardHeight({ title: 'word '.repeat(12), chips: wide })).toBe(CARD_MAX_HEIGHT);
    expect(CARD_MAX_HEIGHT).toBe(132);
  });

  it('clamps a 10,000-character title to two lines', () => {
    expect(cardHeight({ title: 'x'.repeat(10_000), chips: [] })).toBe(84);
    expect(cardHeight({ title: 'word '.repeat(2000), chips: chips('status') })).toBe(112);
  });

  it('shows at most three labels and one "+n" chip, so more labels cannot grow the card', () => {
    const three = Array.from({ length: 3 }, () => ({ kind: 'label', name: 'Customer' }) as const);
    const thirty = Array.from({ length: 30 }, () => ({ kind: 'label', name: 'Customer' }) as const);
    const base = cardHeight({ title: 't', chips: three });
    expect(cardHeight({ title: 't', chips: thirty })).toBeLessThanOrEqual(CARD_MAX_HEIGHT);
    expect(cardHeight({ title: 't', chips: thirty })).toBeGreaterThanOrEqual(base);
  });

  it('stays within the bounds for a very long label name', () => {
    const height = cardHeight({ title: 't', chips: [{ kind: 'label', name: 'n'.repeat(5000) }] });
    expect(height).toBeGreaterThanOrEqual(CARD_MIN_HEIGHT);
    expect(height).toBeLessThanOrEqual(CARD_MAX_HEIGHT);
  });
});
