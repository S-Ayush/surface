import { VIEW_HEX_COLOR } from '@surface/domain';
import { contrastRatio, resolveColor } from '../tokens/contrast.js';
import type { Hex, Theme } from '../tokens/primitives.js';

/**
 * How a custom view colour renders in each theme (SPEC-021 §7.1, design-system §2.2 and §2.3).
 * The stored `#rrggbb` is kept as typed. Per theme, the colour keeps its hue and chroma (OKLCH)
 * and moves only its lightness, as far as needed for 3:1 against `--bg-panel` and `--bg-elevated`
 * (the rule for meaningful icons). A colour that already passes is returned unchanged.
 */

/** The ratio a meaningful icon needs (design-system §2.3). */
export const VIEW_COLOR_MIN_CONTRAST = 3;

type Lch = { readonly l: number; readonly c: number; readonly h: number };
type Rgb = readonly [number, number, number];

const toLinear = (v: number) => (v <= 0.040_45 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const fromLinear = (v: number) => (v <= 0.003_130_8 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

function hexToRgb(hex: string): Rgb {
  const n = Number.parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function rgbToHex([r, g, b]: Rgb): Hex {
  const byte = (v: number) =>
    Math.round(Math.min(1, Math.max(0, v)) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${byte(r)}${byte(g)}${byte(b)}`;
}

/** OKLab by Björn Ottosson (https://bottosson.github.io/posts/oklab/). */
function rgbToLch(rgb: Rgb): Lch {
  const r = toLinear(rgb[0]);
  const g = toLinear(rgb[1]);
  const b = toLinear(rgb[2]);
  const l = Math.cbrt(0.412_221_470_8 * r + 0.536_332_536_3 * g + 0.051_445_992_9 * b);
  const m = Math.cbrt(0.211_903_498_2 * r + 0.680_699_545_1 * g + 0.107_396_956_6 * b);
  const s = Math.cbrt(0.088_302_461_9 * r + 0.281_718_837_6 * g + 0.629_978_700_5 * b);
  const L = 0.210_454_255_3 * l + 0.793_617_785 * m - 0.004_072_046_8 * s;
  const a = 1.977_998_495_1 * l - 2.428_592_205 * m + 0.450_593_709_9 * s;
  const bb = 0.025_904_037_1 * l + 0.782_771_766_2 * m - 0.808_675_766 * s;
  return { l: L, c: Math.hypot(a, bb), h: Math.atan2(bb, a) };
}

/** Linear sRGB of an OKLCH colour, unclamped (outside 0..1 means out of gamut). */
function lchToLinear({ l, c, h }: Lch): Rgb {
  const a = c * Math.cos(h);
  const b = c * Math.sin(h);
  const l_ = (l + 0.396_337_777_4 * a + 0.215_803_757_3 * b) ** 3;
  const m_ = (l - 0.105_561_345_8 * a - 0.063_854_172_8 * b) ** 3;
  const s_ = (l - 0.089_484_177_5 * a - 1.291_485_548 * b) ** 3;
  return [
    4.076_741_662_1 * l_ - 3.307_711_591_3 * m_ + 0.230_969_929_2 * s_,
    -1.268_438_004_6 * l_ + 2.609_757_401_1 * m_ - 0.341_319_396_5 * s_,
    -0.004_196_086_3 * l_ - 0.703_418_614_7 * m_ + 1.707_614_701 * s_,
  ];
}

const EPSILON = 1e-6;
const inGamut = (rgb: Rgb) => rgb.every((v) => v >= -EPSILON && v <= 1 + EPSILON);

/** The most chroma (up to `c`) that `l` and `h` can have inside sRGB: hue and lightness stay. */
export function gamutChroma(l: number, c: number, h: number): number {
  if (inGamut(lchToLinear({ l, c, h }))) return c;
  let lo = 0;
  let hi = c;
  for (let i = 0; i < 24; i += 1) {
    const mid = (lo + hi) / 2;
    if (inGamut(lchToLinear({ l, c: mid, h }))) lo = mid;
    else hi = mid;
  }
  return lo;
}

function lchToHex(color: Lch): Hex {
  const c = gamutChroma(color.l, color.c, color.h);
  const [r, g, b] = lchToLinear({ ...color, c });
  return rgbToHex([fromLinear(r), fromLinear(g), fromLinear(b)]);
}

/** The two surfaces an icon sits on in `theme` (resolved from the tokens, so they cannot drift). */
function surfaces(theme: Theme): readonly Hex[] {
  return [resolveColor(theme, 'bg-panel'), resolveColor(theme, 'bg-elevated')];
}

function passes(hex: Hex, backgrounds: readonly Hex[]): boolean {
  return backgrounds.every((bg) => contrastRatio(hex, bg) >= VIEW_COLOR_MIN_CONTRAST);
}

/** Whether `value` is a custom view colour, `#rrggbb` (the same check as the domain's). */
export function isHexColor(value: string): value is Hex {
  return VIEW_HEX_COLOR.test(value);
}

/**
 * The `#rrggbb` to draw a custom colour with in `theme`. Anything that is not `#rrggbb` is
 * returned unchanged; callers validate with `isViewColor` first.
 */
export function viewColorFor(hex: string, theme: Theme): string {
  if (!isHexColor(hex)) return hex;
  const input: Hex = `#${hex.slice(1).toLowerCase()}`;
  const backgrounds = surfaces(theme);
  if (passes(input, backgrounds)) return input;

  const { l, c, h } = rgbToLch(hexToRgb(input));
  // Light surfaces need a darker icon, dark surfaces a lighter one; contrast only grows that way.
  const target = theme === 'light' ? 0 : 1;
  const at = (lightness: number) => lchToHex({ l: lightness, c, h });
  let pass = target;
  let fail = l;
  for (let i = 0; i < 24; i += 1) {
    const mid = (pass + fail) / 2;
    if (passes(at(mid), backgrounds)) pass = mid;
    else fail = mid;
  }
  // The search assumes contrast grows steadily; step on if rounding to 8 bits left it short.
  let result = at(pass);
  for (let i = 0; i < 100 && !passes(result, backgrounds); i += 1) {
    pass += (target - pass) * 0.05 + (target === 0 ? -0.001 : 0.001);
    result = at(Math.min(1, Math.max(0, pass)));
  }
  return result;
}

/**
 * The colour for a check mark drawn on a swatch of a custom colour: whichever of the theme's
 * `--text-primary` and `--bg-elevated` (opposite ends of the theme) contrasts more with the colour
 * as `viewColorFor` draws it there. Always at least 3:1, for black and white too.
 */
export function viewMarkColorFor(hex: string, theme: Theme): Hex {
  const swatch = viewColorFor(hex, theme);
  const ink = resolveColor(theme, 'text-primary');
  const paper = resolveColor(theme, 'bg-elevated');
  // `swatch` is `#rrggbb` whenever `hex` is; anything else never reaches a swatch.
  if (!isHexColor(swatch)) return ink;
  return contrastRatio(ink, swatch) >= contrastRatio(paper, swatch) ? ink : paper;
}

/** OKLCH of a `#rrggbb`, for the picker's preview and the tests. */
export function hexToLch(hex: string): Lch {
  return rgbToLch(hexToRgb(hex));
}
