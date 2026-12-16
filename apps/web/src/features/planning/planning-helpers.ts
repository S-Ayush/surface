// Small re-exports the planning screens share.
export { cycleDisplayName, issueIdentifier } from '@surface/domain';

/** Fractional keys compare in byte order, never by locale. */
export function compareFractional(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The titles in pasted text (SPEC-030 §3): one per line, without list markers or checkboxes. */
export function pastedTitles(text: string): string[] {
  return text.split(/\r?\n/).flatMap((line) => {
    const title = line
      .trim()
      .replace(/^(?:[-*+•]|\d+[.)])(?:\s+|$)/, '')
      .replace(/^\[[ xX]?\](?:\s+|$)/, '')
      .trim();
    return title === '' ? [] : [title];
  });
}
