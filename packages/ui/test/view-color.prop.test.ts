// SPEC-021 AC-36: every #rrggbb reaches 3:1 on --bg-panel and --bg-elevated in both themes, with
// its hue kept and its chroma kept wherever the colour's lightness leaves room for it.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { contrastRatio, resolveColor } from '../tokens/contrast.js';
import { THEMES } from '../tokens/primitives.js';
import { VIEW_COLOR_MIN_CONTRAST, gamutChroma, hexToLch, viewColorFor } from '../src/view-color.js';

const hexColor = fc
  .tuple(
    fc.integer({ min: 0, max: 255 }),
    fc.integer({ min: 0, max: 255 }),
    fc.integer({ min: 0, max: 255 }),
  )
  .map(([r, g, b]) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`);

const PARAMS = { seed: 2_100_017, numRuns: 2000 };

describe.each(THEMES)('viewColorFor (properties, %s)', (theme) => {
  it('reaches 3:1 on both surfaces for every colour', () => {
    fc.assert(
      fc.property(hexColor, (hex) => {
        const out = viewColorFor(hex, theme);
        expect(out).toMatch(/^#[0-9a-f]{6}$/);
        for (const bg of ['bg-panel', 'bg-elevated'] as const) {
          const ratio = contrastRatio(out as `#${string}`, resolveColor(theme, bg));
          expect(ratio).toBeGreaterThanOrEqual(VIEW_COLOR_MIN_CONTRAST);
        }
      }),
      propertyParameters(PARAMS),
    );
  });

  it('keeps hue and chroma, moving lightness only', () => {
    fc.assert(
      fc.property(hexColor, (hex) => {
        const before = hexToLch(hex);
        const after = hexToLch(viewColorFor(hex, theme));
        if (viewColorFor(hex, theme) === hex.toLowerCase()) return;
        // 8-bit rounding makes the hue of a near-grey meaningless: judge colours with some chroma.
        if (before.c > 0.06 && after.c > 0.03) {
          const turn = Math.abs(after.h - before.h);
          expect(Math.min(turn, 2 * Math.PI - turn)).toBeLessThan(0.12);
        }
        // Chroma is kept as far as the gamut allows at the new lightness.
        const room = gamutChroma(after.l, before.c, after.h);
        expect(after.c).toBeGreaterThanOrEqual(room - 0.02);
        expect(after.c).toBeLessThanOrEqual(before.c + 0.02);
      }),
      propertyParameters({ ...PARAMS, seed: 2_100_018 }),
    );
  });
});
