// SPEC-021 AC-36 / §7.1: a custom view colour renders at 3:1 on --bg-panel and --bg-elevated in
// both themes; the nine presets use the palette's own values (checked for contrast here too, and
// for all twelve hues on every surface in contrast.test.ts); the check mark on a custom swatch.
import { VIEW_COLOR_PRESETS } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import { contrastRatio, resolveColor } from '../tokens/contrast.js';
import { THEMES } from '../tokens/primitives.js';
import {
  VIEW_COLOR_MIN_CONTRAST,
  hexToLch,
  viewColorFor,
  viewMarkColorFor,
} from '../src/view-color.js';

const SURFACES = ['bg-panel', 'bg-elevated'] as const;

describe('viewColorFor', () => {
  it('leaves a colour that already reaches 3:1 unchanged (lowercased)', () => {
    expect(viewColorFor('#3B82F6', 'light')).toBe('#3b82f6');
    expect(viewColorFor('#3b82f6', 'dark')).toBe('#3b82f6');
  });

  it('darkens a pale colour in the light theme and lightens a dark one in the dark theme', () => {
    const paleLight = viewColorFor('#fde68a', 'light');
    expect(hexToLch(paleLight).l).toBeLessThan(hexToLch('#fde68a').l);
    const darkDark = viewColorFor('#1e3a8a', 'dark');
    expect(hexToLch(darkDark).l).toBeGreaterThan(hexToLch('#1e3a8a').l);
  });

  it('keeps the hue of the colour it moves', () => {
    const before = hexToLch('#fde68a');
    const after = hexToLch(viewColorFor('#fde68a', 'light'));
    expect(Math.abs(after.h - before.h)).toBeLessThan(0.1);
  });

  it.each(THEMES)('moves white and black to a passing colour in the %s theme', (theme) => {
    for (const hex of ['#ffffff', '#000000']) {
      const out = viewColorFor(hex, theme);
      for (const bg of SURFACES) {
        expect(contrastRatio(out as `#${string}`, resolveColor(theme, bg))).toBeGreaterThanOrEqual(
          VIEW_COLOR_MIN_CONTRAST,
        );
      }
    }
  });

  it('returns anything that is not #rrggbb unchanged', () => {
    expect(viewColorFor('teal', 'light')).toBe('teal');
    expect(viewColorFor('#fff', 'dark')).toBe('#fff');
  });
});

describe.each(THEMES)('the nine presets in the %s theme', (theme) => {
  it.each(VIEW_COLOR_PRESETS)('%s reaches 3:1 on both surfaces', (hue) => {
    for (const bg of SURFACES) {
      const ratio = contrastRatio(resolveColor(theme, `label-${hue}`), resolveColor(theme, bg));
      expect(ratio).toBeGreaterThanOrEqual(VIEW_COLOR_MIN_CONTRAST);
    }
  });
});

describe.each(THEMES)('the check mark on a custom swatch (%s theme)', (theme) => {
  it.each(['#000000', '#ffffff', '#808080', '#3b82f6', '#fde68a', '#1e3a8a', '#ff0000'])(
    'is visible on %s as drawn in this theme',
    (hex) => {
      const swatch = viewColorFor(hex, theme) as `#${string}`;
      const mark = viewMarkColorFor(hex, theme);
      expect(contrastRatio(mark, swatch)).toBeGreaterThanOrEqual(VIEW_COLOR_MIN_CONTRAST);
    },
  );

  it('is a token colour of this theme, never a new one', () => {
    const allowed = [resolveColor(theme, 'text-primary'), resolveColor(theme, 'bg-elevated')];
    for (const hex of ['#000000', '#ffffff', '#3b82f6']) {
      expect(allowed).toContain(viewMarkColorFor(hex, theme));
    }
  });
});
