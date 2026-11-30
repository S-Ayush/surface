// SPEC-020 §4.5, AC-24: properties of cardHeight over titles and chip lists.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  CARD_MAX_HEIGHT,
  CARD_MIN_HEIGHT,
  cardHeight,
  type ChipSpec,
} from '../src/board-card-height.js';

const PARAMS = { numRuns: 1000, seed: 20_240_815 } as const;

const title = fc.oneof(
  fc.string({ maxLength: 400, unit: 'grapheme' }),
  fc.array(fc.stringMatching(/^[a-z]{1,12}$/), { maxLength: 80 }).map((words) => words.join(' ')),
  fc.nat({ max: 12_000 }).map((n) => 'x'.repeat(n)),
);
const chip: fc.Arbitrary<ChipSpec> = fc.oneof(
  fc.constantFrom<ChipSpec>(
    { kind: 'status' },
    { kind: 'priority' },
    { kind: 'estimate' },
    { kind: 'due' },
    { kind: 'created' },
    { kind: 'updated' },
  ),
  fc
    .string({ maxLength: 200, unit: 'grapheme' })
    .map((name): ChipSpec => ({ kind: 'label', name })),
);
const chips = fc.array(chip, { maxLength: 30 });

describe('cardHeight properties', () => {
  it('gives the same height for the same input and an integer in [72, 132]', () => {
    fc.assert(
      fc.property(title, chips, (t, c) => {
        const height = cardHeight({ title: t, chips: c });
        expect(cardHeight({ title: t, chips: [...c] })).toBe(height);
        expect(Number.isInteger(height)).toBe(true);
        expect(height).toBeGreaterThanOrEqual(CARD_MIN_HEIGHT);
        expect(height).toBeLessThanOrEqual(CARD_MAX_HEIGHT);
      }),
      propertyParameters(PARAMS),
    );
  });

  it('never gives a smaller height for a longer title', () => {
    fc.assert(
      fc.property(title, fc.string({ maxLength: 200 }), chips, (t, extra, c) => {
        expect(cardHeight({ title: t + extra, chips: c })).toBeGreaterThanOrEqual(
          cardHeight({ title: t, chips: c }),
        );
        expect(cardHeight({ title: t + ' ' + extra, chips: c })).toBeGreaterThanOrEqual(
          cardHeight({ title: t, chips: c }),
        );
      }),
      propertyParameters(PARAMS),
    );
  });

  it('does not depend on the order of the chips', () => {
    fc.assert(
      fc.property(title, chips, (t, c) => {
        expect(cardHeight({ title: t, chips: [...c].reverse() })).toBe(
          cardHeight({ title: t, chips: c }),
        );
      }),
      propertyParameters(PARAMS),
    );
  });

  it('never gives a smaller height when any chip is added at any position (AC-24)', () => {
    fc.assert(
      fc.property(title, chips, chip, fc.nat(), (t, c, added, at) => {
        const index = at % (c.length + 1);
        const more = [...c.slice(0, index), added, ...c.slice(index)];
        expect(cardHeight({ title: t, chips: more })).toBeGreaterThanOrEqual(
          cardHeight({ title: t, chips: c }),
        );
      }),
      propertyParameters(PARAMS),
    );
  });

  it('does not throw for any input', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary' }), chips, (t, c) => {
        expect(() => cardHeight({ title: t, chips: c })).not.toThrow();
      }),
      propertyParameters({ numRuns: 300, seed: 20_240_816 }),
    );
  });
});
