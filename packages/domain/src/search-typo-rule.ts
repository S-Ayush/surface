// SPEC-023 §3.3 (D30) and §4.1: the device's typo rule. The server's rule is open (D32) and is
// not decided here. S12 sets MiniSearch's fuzziness from these constants; S6b compares the
// server's options with this rule.
import { searchWordLength } from './search-query.js';

/** A word of `minLength` or more letters and digits may differ by `edits` edits. Ascending. */
export const TYPO_EDIT_LIMITS: readonly { readonly minLength: number; readonly edits: number }[] = [
  { minLength: 4, edits: 1 },
  { minLength: 8, edits: 2 },
];

/** Edits a word may differ by: 0 below 4 letters and digits, 1 from 4, 2 from 8 (D30). */
export function allowedEdits(word: string): number {
  const length = searchWordLength(word);
  let edits = 0;
  for (const limit of TYPO_EDIT_LIMITS) {
    if (length >= limit.minLength) edits = limit.edits;
  }
  return edits;
}

/** Levenshtein distance over the code points of the NFC forms; a swap of two letters counts as two edits. */
export function levenshtein(a: string, b: string): number {
  // NFC first, so a letter typed as two characters is one letter (D34).
  const x = Array.from(a.normalize('NFC'));
  const y = Array.from(b.normalize('NFC'));
  let previous = Array.from({ length: y.length + 1 }, (_, i) => i);
  for (let i = 1; i <= x.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= y.length; j += 1) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1;
      row.push(
        Math.min((previous[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + cost),
      );
    }
    previous = row;
  }
  return previous[y.length] ?? 0;
}
