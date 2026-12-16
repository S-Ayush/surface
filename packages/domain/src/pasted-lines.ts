/**
 * Pasted text as sub-issue titles (SPEC-030 §3 "Paste a list"): one title per line, without list
 * markers and checkboxes; empty lines are skipped. Titles are not validated here: the caller
 * checks each with `issueTitleProblem` and names `line` in the message (E-3).
 */

export interface PastedLine {
  /** 1-based line number in the pasted text, empty lines counted. */
  readonly line: number;
  readonly title: string;
}

const LINE_BREAK = /\r\n|[\n\r\u{2028}\u{2029}]/u;
/** `-`, `*`, `+`, a bullet character, or a number with `.` or `)`, followed by space or the end. */
const LIST_MARKER = /^(?:[-*+•◦▪‣]|\d{1,9}[.)])(?:\s+|$)/;
const CHECKBOX = /^(?:\[[ xX]?\]|[☐☑☒])(?:\s+|$)/;

export function parsePastedLines(text: string): PastedLine[] {
  const lines: PastedLine[] = [];
  for (const [index, raw] of text.split(LINE_BREAK).entries()) {
    const title = raw.trim().replace(LIST_MARKER, '').replace(CHECKBOX, '').trim();
    if (title !== '') lines.push({ line: index + 1, title });
  }
  return lines;
}
