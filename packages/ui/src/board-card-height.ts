// SPEC-020 §4.5: a board card's height is a pure function of its data, so VirtualGrid knows every
// offset before anything renders and never measures the DOM (design-system §5.4).

/** One property chip the card shows. A property with no value has no chip (§4.5). */
export type ChipSpec =
  | { readonly kind: 'label' | 'project' | 'cycle' | 'milestone'; readonly name: string }
  | { readonly kind: 'status' | 'priority' | 'estimate' | 'due' | 'created' | 'updated' };

/** The card's box, in px. They mirror the board tokens (`--board-card-*`, tokens/component.ts). */
export const CARD_MIN_HEIGHT = 72;
export const CARD_PADDING = 12;
export const CARD_ID_HEIGHT = 16;
export const CARD_ID_GAP = 4;
export const CARD_LINE_HEIGHT = 20;
export const CARD_CHIP_ROW_GAP = 8;
export const CARD_CHIP_ROW_HEIGHT = 20;
export const CARD_MAX_TITLE_LINES = 2;
export const CARD_MAX_CHIP_ROWS = 2;
/** At most this many label chips; the rest collapse into one "+n" chip (SPEC-020 §3.8). */
export const CARD_MAX_LABELS = 3;
export const CARD_MAX_HEIGHT =
  2 * CARD_PADDING +
  CARD_ID_HEIGHT +
  CARD_ID_GAP +
  CARD_LINE_HEIGHT * CARD_MAX_TITLE_LINES +
  CARD_CHIP_ROW_GAP +
  CARD_CHIP_ROW_HEIGHT * CARD_MAX_CHIP_ROWS;

/** Column 320 less the column's 8 px padding on both sides, less the card's 12 px padding on both. */
export const CARD_INNER_WIDTH = 280;
/** The avatar (20) and its 8 px gap stay reserved whether or not there is an assignee. */
export const CARD_AVATAR_RESERVED = 28;
/**
 * Title capacity of a line, in average characters: the title is about 268 px wide (the card less its
 * padding and the avatar), and Inter 13 px / 500 measured 6.05 to 6.25 px a character on English
 * titles. Narrow and wide glyphs count for less and more (`textUnits`), so a title that fits one
 * line doesn't get a blank second one.
 */
export const CARD_TITLE_CHARS_PER_LINE = 40;

/**
 * Estimated width of each chip, its 4 px gap to the next one included. Settled against the real
 * font in PLAN-020 S15 (see "As built").
 */
export const CHIP_WIDTH = {
  status: 104,
  priority: 34,
  estimate: 32,
  due: 56,
  created: 56,
  updated: 60,
  overflow: 32,
} as const;
/** Measured: "Bug" 54.4, "Web" 57.7, a 17-letter name 141.8 (capped at the chip's max width of 120). */
const LABEL_BASE = 38;
const LABEL_PER_CHAR = 7;
/** The chip's `max-width` (`--board-card-label-max-width`). */
export const CARD_LABEL_MAX_WIDTH = 120;
/** The 4 px between chips (`--space-4`), folded into every chip width. */
export const CHIP_GAP = 4;

export function labelChipWidth(name: string): number {
  // min(120, 38 + 7n) + 4 is min(124, 42 + 7n): the gap added to both the cap and the fixed part.
  return Math.min(
    CARD_LABEL_MAX_WIDTH + CHIP_GAP,
    LABEL_BASE + CHIP_GAP + LABEL_PER_CHAR * Array.from(name).length,
  );
}

/** A word's width in average characters: thin glyphs take about 0.6 of one, the widest 1.5. */
function textUnits(word: string): number {
  let units = 0;
  for (const char of word) {
    units += "iljtfrI.,:;'|!()[] ".includes(char) ? 0.6 : 'MWm@%'.includes(char) ? 1.5 : 1;
  }
  return units;
}

/** Greedy word wrap over code points; a word longer than a line breaks at the limit. Empty is one line. */
export function wrapLines(text: string, charsPerLine: number): number {
  const limit = Math.max(1, Math.floor(charsPerLine));
  let lines = 1;
  let used = 0;
  for (const word of text.split(/\s+/)) {
    if (word === '') continue;
    let length = textUnits(word);
    // A word that fits the rest of the line (after a space) stays on it; else it starts a new line.
    if (used > 0) {
      const space = textUnits(' ');
      if (used + space + length <= limit) {
        used += space + length;
        continue;
      }
      lines += 1;
    }
    // A long word fills whole lines, and its tail starts the last one.
    while (length > limit) {
      length -= limit;
      lines += 1;
    }
    used = length;
  }
  return lines;
}

/**
 * The widths the height rule sums (SPEC-020 §4.5 item 2). The card shows the first three labels in
 * order, but the sum counts the three widest, so adding a chip anywhere never lowers it (AC-24):
 * with the first three, a short label added in front could push a wide one into "+n". Any three
 * labels the card shows are never wider than the three widest, so the card still fits its row
 * count; the cost is a little slack (§3.5). More than three labels add one "+n" chip, always.
 */
export function chipWidthsForHeight(chips: readonly ChipSpec[]): number[] {
  const widths: number[] = [];
  const labels: number[] = [];
  for (const chip of chips) {
    if (chip.kind === 'label') labels.push(labelChipWidth(chip.name));
    // A project, cycle or milestone chip is a name, capped like a label's (SPEC-020 §3.8).
    else if (chip.kind === 'project' || chip.kind === 'cycle' || chip.kind === 'milestone') {
      widths.push(labelChipWidth(chip.name));
    } else widths.push(CHIP_WIDTH[chip.kind]);
  }
  labels.sort((a, b) => b - a);
  widths.push(...labels.slice(0, CARD_MAX_LABELS));
  if (labels.length > CARD_MAX_LABELS) widths.push(CHIP_WIDTH.overflow);
  return widths;
}

export function titleLineCount(title: string): number {
  return Math.min(CARD_MAX_TITLE_LINES, wrapLines(title, CARD_TITLE_CHARS_PER_LINE));
}

export function chipRowCount(chips: readonly ChipSpec[]): number {
  if (chips.length === 0) return 0;
  const sum = chipWidthsForHeight(chips).reduce((total, width) => total + width, 0);
  return Math.min(CARD_MAX_CHIP_ROWS, Math.max(1, Math.ceil(sum / CARD_INNER_WIDTH)));
}

export type CardHeightInput = {
  /** The issue title. */
  readonly title: string;
  /** One per property the card shows that has a value, in order (SPEC-020 §3.8). */
  readonly chips: readonly ChipSpec[];
};

/** The card's height in px, an integer in [72, 132] (SPEC-020 §4.5). */
export function cardHeight({ title, chips }: CardHeightInput): number {
  const rows = chipRowCount(chips);
  return Math.max(
    CARD_MIN_HEIGHT,
    2 * CARD_PADDING +
      CARD_ID_HEIGHT +
      CARD_ID_GAP +
      CARD_LINE_HEIGHT * titleLineCount(title) +
      (rows > 0 ? CARD_CHIP_ROW_GAP + CARD_CHIP_ROW_HEIGHT * rows : 0),
  );
}
