// PLAN-022 S23 (SPEC-022 §3.6 item 4, AC-21; E6, E13): an undo leaves alone each field someone
// changed since, and the toast says so. Written, not run.
import type { InverseRead, OperationCall } from '@surface/operations';
import { describe, expect, it } from 'vitest';
import {
  changedSinceMessage,
  expectedAfter,
  narrowInverse,
} from '../src/features/undo/changed-since.js';

const A = '01900000-0000-7000-8000-0000000000a1';
const B = '01900000-0000-7000-8000-0000000000a2';
const DONE = '01900000-0000-7000-8000-0000000000c1';

function readOf(rows: Record<string, Record<string, unknown>>): InverseRead {
  return {
    get: (model: string, id: string) => (model === 'Issue' ? rows[id] : undefined),
    find: () => [],
    neighbour: () => undefined,
  };
}

const back = (issue: string, fields: Record<string, unknown>): OperationCall => ({
  op: 'issue.update',
  input: { issue, ...fields },
});

describe('what a forward expects to find', () => {
  it('reads each issue and the fields it sets, by id', () => {
    const read = readOf({ [A]: { id: A }, [B]: { id: B } });
    const expected = expectedAfter(
      'issue.bulkUpdate',
      {
        updates: [
          { issue: A, priority: 1 },
          { issue: B, status: DONE, priority: 1 },
        ],
      },
      read,
    );
    expect(expected).toEqual({ [A]: { priority: 1 }, [B]: { status: DONE, priority: 1 } });
  });

  it('leaves out a human reference it cannot compare', () => {
    const read = readOf({ [A]: { id: A } });
    expect(expectedAfter('issue.update', { issue: A, assignee: 'me', priority: 2 }, read)).toEqual({
      [A]: { priority: 2 },
    });
  });
});

describe('undo after someone changed a field (E6, E13)', () => {
  it('sends the inverse as it is when nothing changed', () => {
    const read = readOf({ [A]: { id: A, priority: 1 } });
    const calls = [back(A, { priority: 3 })];
    const narrowed = narrowInverse(calls, { [A]: { priority: 1 } }, read);
    expect(narrowed).toEqual({ calls, total: 1, changed: 0 });
  });

  it('drops the field that was changed since and keeps the rest', () => {
    const read = readOf({ [A]: { id: A, priority: 4, statusId: DONE } });
    const narrowed = narrowInverse(
      [back(A, { priority: 3, status: 'todo' })],
      { [A]: { priority: 1, status: DONE } },
      read,
    );
    expect(narrowed.calls).toEqual([back(A, { status: 'todo' })]);
    expect(narrowed.changed).toBe(0);
  });

  it('leaves a changed issue out of a bulk undo and counts it', () => {
    const read = readOf({ [A]: { id: A, priority: 1 }, [B]: { id: B, priority: 4 } });
    const narrowed = narrowInverse(
      [
        {
          op: 'issue.bulkUpdate',
          input: {
            updates: [
              { issue: A, priority: 3 },
              { issue: B, priority: 3 },
            ],
          },
        },
      ],
      { [A]: { priority: 1 }, [B]: { priority: 1 } },
      read,
    );
    expect(narrowed.calls).toEqual([
      { op: 'issue.bulkUpdate', input: { updates: [{ issue: A, priority: 3 }] } },
    ]);
    expect([narrowed.total, narrowed.changed]).toEqual([2, 1]);
  });

  it('sends without comparing an issue the device does not hold (§4.4)', () => {
    const narrowed = narrowInverse(
      [back(A, { priority: 3 })],
      { [A]: { priority: 1 } },
      readOf({}),
    );
    expect(narrowed.changed).toBe(0);
    expect(narrowed.calls).toHaveLength(1);
  });

  it('says how many were left as they are', () => {
    expect(changedSinceMessage('set priority of 12 issues to High', 12, 3)).toBe(
      'Undo set priority of 9 of 12 issues to High. 3 were changed since, so they were left as they are.',
    );
    expect(changedSinceMessage('set priority of ENG-1 to High', 1, 1)).toBe(
      "Can't undo set priority of ENG-1 to High: it was changed since.",
    );
  });
});
