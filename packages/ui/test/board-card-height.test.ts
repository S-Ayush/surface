// SPEC-020 §4.5, AC-24: card height is a pure function of the card's data.
import { describe, expect, it } from 'vitest';
import {
  CARD_MAX_HEIGHT,
  CARD_MIN_HEIGHT,
  cardHeight,
  CHIP_WIDTH,
  chipRowBreak,
  chipRowCount,
  chipWidthsForHeight,
  labelChipWidth,
  wrapLines,
  type ChipSpec,
} from '../src/board-card-height.js';

const chips = (...kinds: ChipSpec['kind'][]): ChipSpec[] =>
  kinds.map((kind) =>
    kind === 'label' || kind === 'project' || kind === 'cycle' || kind === 'milestone'
      ? { kind, name: 'Bug' }
      : { kind },
  );

describe('labelChipWidth: min(124, 42 + 7 * name length), SPEC-020 §4.5 item 2', () => {
  it('has the expected widths, written out', () => {
    expect(labelChipWidth('')).toBe(42);
    expect(labelChipWidth('Bug')).toBe(63);
    // 11 characters is the last length under the cap (42 + 77), 12 the first at it (42 + 84 > 124).
    expect(labelChipWidth('a'.repeat(11))).toBe(119);
    expect(labelChipWidth('a'.repeat(12))).toBe(124);
    expect(labelChipWidth('a'.repeat(13))).toBe(124);
    expect(labelChipWidth('a'.repeat(500))).toBe(124);
  });

  it('gives CJK, M, W and capitals more room than lower case', () => {
    expect(labelChipWidth('設計')).toBe(42 + 2 * 13);
    expect(labelChipWidth('WM')).toBe(42 + 2 * 12);
    expect(labelChipWidth('QA')).toBe(42 + 14 + 1.5);
    expect(labelChipWidth('Qa')).toBe(42 + 14);
  });

  it('counts code points, so an emoji is one character', () => {
    expect(labelChipWidth('😀😀')).toBe(56);
  });
});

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

  it('does not lower the height when a short label is added in front of a wide one (AC-24)', () => {
    // The reviewer's example. Counting the first three labels, the new label pushes the wide one
    // into "+n" and the sum drops to one row; counting the three widest, it cannot.
    const label = (name: string): ChipSpec => ({ kind: 'label', name });
    const before: ChipSpec[] = [
      label('Bug'),
      label('Bug'),
      label('Customer-reported'),
      { kind: 'estimate' },
    ];
    const after: ChipSpec[] = [label('a'), ...before];
    expect(chipRowCount(before)).toBe(2);
    expect(chipRowCount(after)).toBe(2);
    expect(cardHeight({ title: 't', chips: after })).toBeGreaterThanOrEqual(
      cardHeight({ title: 't', chips: before }),
    );
  });

  it('counts a fourth label as one "+n" chip and sums the three widest labels', () => {
    const label = (name: string): ChipSpec => ({ kind: 'label', name });
    const widths = chipWidthsForHeight([
      label('a'),
      label('Customer-reported'),
      label('b'),
      label('c'),
    ]);
    expect(widths).toHaveLength(4);
    expect(widths.at(-1)).toBe(CHIP_WIDTH.overflow);
    expect(chipWidthsForHeight([label('a'), label('b'), label('c')])).toHaveLength(3);
  });

  it('stays within the bounds for a very long label name', () => {
    const height = cardHeight({ title: 't', chips: [{ kind: 'label', name: 'n'.repeat(5000) }] });
    expect(height).toBeGreaterThanOrEqual(CARD_MIN_HEIGHT);
    expect(height).toBeLessThanOrEqual(CARD_MAX_HEIGHT);
  });
});

describe('project, cycle and milestone chips (SPEC-020 §3.8)', () => {
  it('are sized by their text, with a long project name capped', () => {
    for (const kind of ['project', 'cycle', 'milestone'] as const) {
      expect(chipWidthsForHeight([{ kind, name: 'Bug' }])).toEqual([29]);
      expect(chipWidthsForHeight([{ kind, name: 'n'.repeat(500) }])).toEqual([128]);
    }
  });

  it('are never collapsed into a "+n" chip, whatever the number of labels', () => {
    const labels: ChipSpec[] = ['a', 'b', 'c', 'd'].map((name) => ({ kind: 'label', name }));
    const widths = chipWidthsForHeight([...labels, { kind: 'project', name: 'Alpha' }]);
    expect(widths).toHaveLength(3 + 1 + 1);
  });

  it('never lower the height when added (AC-24)', () => {
    const before = chips('status', 'priority', 'estimate', 'due');
    const after = [...before, ...chips('project', 'cycle', 'milestone')];
    expect(cardHeight({ title: 't', chips: after })).toBeGreaterThanOrEqual(
      cardHeight({ title: 't', chips: before }),
    );
  });
});

describe('the second chip row (SPEC-020 §4.5 item 2)', () => {
  const project: ChipSpec = { kind: 'project', name: 'Onboarding redo' };

  it('is not reserved for values that fit one line', () => {
    const short: ChipSpec[] = [
      { kind: 'priority' },
      { kind: 'label', name: 'Bug' },
      project,
      { kind: 'due', text: '3 Jan' },
    ];
    expect(chipRowCount(short)).toBe(1);
    expect(chipRowBreak(short)).toBeNull();
  });

  it('starts at the first chip that does not fit', () => {
    const wide: ChipSpec[] = [project, project, project];
    expect(chipRowCount(wide)).toBe(2);
    expect(chipRowBreak(wide)).toBe(2);
  });

  it('is drawn even when only the widest-label sum asks for it', () => {
    const labels: ChipSpec[] = ['a', 'b', 'c', 'a very long label name'].map((name) => ({
      kind: 'label',
      name,
    }));
    const chips: ChipSpec[] = [...labels, project];
    expect(chipRowCount(chips)).toBe(2);
    expect(chipRowBreak(chips)).not.toBeNull();
  });
});
