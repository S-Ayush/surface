// PLAN-022 S14, SPEC-022 §3.2, E24, E29, E52: the wording and counts of one bulk change.
// Written, not run.
import type { QueueResult } from '@surface/sync-client';
import { describe, expect, it } from 'vitest';
import { bulkAggregator, summariseBulk } from '../src/features/issues/bulk-outcome.js';

const ok = (...skipped: { index: number; message: string }[]): QueueResult => ({
  status: 'ok',
  skipped: skipped.map((s) => ({ ...s, code: 'CONFLICT' as const })),
});
const issues = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `ENG-${from + i + 1}`);

describe('summariseBulk', () => {
  it('says "Updated 12 issues" when nothing was skipped, and makes an undo entry', () => {
    const outcome = summariseBulk([{ issues: issues(12), result: ok() }]);
    expect(outcome.message).toBe('Updated 12 issues');
    expect(outcome.kind).toBe('updated');
    expect(outcome.undoable).toBe(true);
  });

  it('names the first two reasons and counts the rest when some were left out', () => {
    const outcome = summariseBulk([
      {
        issues: issues(12),
        result: ok(
          { index: 3, message: 'ENG-4 was deleted.' },
          { index: 6, message: 'ENG-7 is archived.' },
          { index: 8, message: 'Issue not found.' },
        ),
      },
    ]);
    expect(outcome.kind).toBe('partial');
    expect(outcome.message).toBe(
      "Updated 9 of 12 issues. 3 weren't changed: ENG-4 was deleted, ENG-7 is archived, and 1 more.",
    );
    expect(outcome.skipped.map((s) => s.issue)).toEqual(['ENG-4', 'ENG-7', 'ENG-9']);
    expect(outcome.confirmed[0]).toHaveLength(9);
  });

  it('says none were changed, with no undo entry (E29)', () => {
    const outcome = summariseBulk([
      {
        issues: issues(3),
        result: ok(
          { index: 0, message: 'ENG-1 was deleted.' },
          { index: 1, message: 'ENG-2 is archived.' },
          { index: 2, message: 'ENG-3 was deleted.' },
        ),
      },
    ]);
    expect(outcome.kind).toBe('none');
    expect(outcome.undoable).toBe(false);
    expect(outcome.message).toBe(
      'None of the 3 issues were changed: ENG-1 was deleted, ENG-2 is archived, and 1 more.',
    );
  });

  it('counts a refused chunk as not changed and keeps only the confirmed chunks for undo (E24)', () => {
    const outcome = summariseBulk([
      { issues: issues(250), result: ok() },
      {
        issues: issues(50, 250),
        result: { status: 'rejected', error: { code: 'FORBIDDEN', message: 'No.' } },
      },
    ]);
    expect(outcome.kind).toBe('partial');
    expect(outcome.changed).toBe(250);
    expect(outcome.confirmed).toHaveLength(1);
    expect(outcome.message.startsWith('Updated 250 of 300 issues. 50 weren')).toBe(true);
  });

  it('is cautious about a lost result (E52)', () => {
    const outcome = summariseBulk([
      { issues: issues(5), result: { status: 'ok', resultLost: true } },
    ]);
    expect(outcome.kind).toBe('unknown');
    expect(outcome.message).toBe('Updated. Some issues may not have changed.');
    expect(outcome.undoable).toBe(false);
  });
});

describe('bulkAggregator', () => {
  it('reports once, after the last chunk answers, in any order', () => {
    const seen: string[] = [];
    const hear = bulkAggregator([issues(2), issues(2, 2), issues(1, 4)], (o) =>
      seen.push(o.message),
    );
    hear(2, ok());
    hear(0, ok());
    expect(seen).toEqual([]);
    hear(1, ok());
    hear(1, ok());
    expect(seen).toEqual(['Updated 5 issues']);
  });
});
