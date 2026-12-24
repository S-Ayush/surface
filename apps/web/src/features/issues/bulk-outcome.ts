// What one bulk change did, from the answers of its chunks (SPEC-022 §3.2, E24, E25, E29, E50, E52;
// PLAN-022 S14). Pure: the wording and the counts; the toast and the dispatch are elsewhere.
import type { QueueResult } from '@surface/sync-client';

/** One issue the server left out, with the reason in the server's words. */
export interface SkippedLine {
  /** The issue as the patch named it (an id or `ENG-42`); the screen shows its identifier. */
  readonly issue: string;
  readonly message: string;
}

/** What one chunk reported: the issues it carried, in patch order, and the queue's answer. */
export interface ChunkReport {
  readonly issues: readonly string[];
  readonly result: QueueResult;
}

export type BulkOutcomeKind =
  /** Every issue changed. */
  | 'updated'
  /** Some changed, some were skipped or in a refused chunk. */
  | 'partial'
  /** Nothing changed. */
  | 'none'
  /** A result was lost: it applied, what was skipped is unknown (E52). */
  | 'unknown';

export interface BulkOutcome {
  readonly kind: BulkOutcomeKind;
  readonly total: number;
  readonly changed: number;
  readonly skipped: readonly SkippedLine[];
  /** The issues of each chunk that was applied, for the undo entry: confirmed chunks only (E24). */
  readonly confirmed: readonly (readonly string[])[];
  /** The toast's text. */
  readonly message: string;
  /** Whether an undo entry is made (none when nothing changed, E29). */
  readonly undoable: boolean;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The reasons of the first two skipped issues, then "and N more" (E29). */
function reasons(skipped: readonly SkippedLine[]): string {
  const shown = skipped.slice(0, 2).map((line) => line.message.replace(/\.$/, ''));
  const rest = skipped.length - shown.length;
  if (rest <= 0) return shown.join(' and ');
  return `${shown.join(', ')}, and ${rest} more`;
}

/** The verb of the toast's text: "Updated 12 issues" for a property change, "Deleted 12 issues". */
export interface BulkWords {
  /** "Updated" */
  readonly past: string;
  /** "changed": "3 weren't changed". */
  readonly notDone: string;
  /** The text of a result that was lost (E52). */
  readonly lost: string;
}

export const UPDATE_WORDS: BulkWords = {
  past: 'Updated',
  notDone: 'changed',
  lost: 'Updated. Some issues may not have changed.',
};

export function summariseBulk(
  chunks: readonly ChunkReport[],
  words: BulkWords = UPDATE_WORDS,
): BulkOutcome {
  const total = chunks.reduce((sum, c) => sum + c.issues.length, 0);
  const skipped: SkippedLine[] = [];
  const confirmed: string[][] = [];
  let changed = 0;
  let unknown = false;
  for (const { issues, result } of chunks) {
    if (result.status === 'rejected') {
      continue;
    }
    if (result.resultLost === true) {
      unknown = true;
      changed += issues.length;
      confirmed.push([...issues]);
      continue;
    }
    const left = new Set<number>();
    for (const entry of result.skipped) {
      const issue = issues[entry.index];
      if (issue === undefined) continue;
      left.add(entry.index);
      skipped.push({ issue, message: entry.message });
    }
    changed += issues.length - left.size;
    confirmed.push(issues.filter((_, at) => !left.has(at)));
  }
  const notChanged = total - changed;
  if (unknown) {
    return {
      kind: 'unknown',
      total,
      changed,
      skipped,
      confirmed,
      message: words.lost,
      undoable: false,
    };
  }
  if (changed === 0) {
    const why = skipped.length > 0 ? `: ${reasons(skipped)}.` : '.';
    const head =
      total === 1
        ? `The issue was not ${words.notDone}`
        : `None of the ${total} issues were ${words.notDone}`;
    return {
      kind: 'none',
      total,
      changed,
      skipped,
      confirmed: [],
      message: `${head}${why}`,
      undoable: false,
    };
  }
  if (notChanged === 0) {
    return {
      kind: 'updated',
      total,
      changed,
      skipped,
      confirmed,
      message: `${words.past} ${plural(total, 'issue', 'issues')}`,
      undoable: true,
    };
  }
  const left = skipped.length > 0 ? ` ${reasons(skipped)}.` : '';
  const count =
    notChanged === 1 ? `1 wasn't ${words.notDone}` : `${notChanged} weren't ${words.notDone}`;
  return {
    kind: 'partial',
    total,
    changed,
    skipped,
    confirmed,
    message: `${words.past} ${changed} of ${plural(total, 'issue', 'issues')}. ${count}${skipped.length > 0 ? ':' : '.'}${left}`,
    undoable: true,
  };
}

/**
 * Hears the chunks of one change, in any order, and calls `done` once with the whole outcome when
 * the last one has answered (SPEC-022 §4.3: one toast and one undo payload for all chunks).
 */
export function bulkAggregator(
  issuesByChunk: readonly (readonly string[])[],
  done: (outcome: BulkOutcome) => void,
  words: BulkWords = UPDATE_WORDS,
): (chunk: number, result: QueueResult) => void {
  const heard = new Map<number, QueueResult>();
  let finished = false;
  return (index, result) => {
    if (finished || index < 0 || index >= issuesByChunk.length || heard.has(index)) return;
    heard.set(index, result);
    if (heard.size < issuesByChunk.length) return;
    finished = true;
    done(
      summariseBulk(
        issuesByChunk.map((issues, at) => ({
          issues,
          result: heard.get(at) ?? { status: 'ok', skipped: [] },
        })),
        words,
      ),
    );
  };
}
