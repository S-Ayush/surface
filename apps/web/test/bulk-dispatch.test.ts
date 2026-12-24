// PLAN-022 S14: a fake selection of 600 issues dispatches three chunks, in order, and reports one
// outcome; over 1,000 sends nothing. And the unheld rule (D30, E45, E56). Written, not run.
import { issueBulkUpdate } from '@surface/operations';
import type { QueueResult } from '@surface/sync-client';
import { describe, expect, it } from 'vitest';
import { bulkAvailability } from '../src/features/issues/bulk-availability.js';
import { dispatchBulk, type BulkStore } from '../src/features/issues/bulk-dispatch.js';

const patches = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ issue: `ENG-${i + 1}`, priority: 2 as const }));

function fakeStore(answer: (chunk: number) => QueueResult) {
  const sent: { op: unknown; size: number }[] = [];
  const store: BulkStore = {
    dispatch(op, input, options) {
      const at = sent.length;
      sent.push({ op, size: input.updates.length });
      options?.onResult?.(answer(at));
      return Promise.resolve({ status: 'confirmed' });
    },
  };
  return { store, sent };
}

describe('dispatchBulk', () => {
  it('sends 600 issues as three bulkUpdate chunks in order and reports one outcome', async () => {
    const { store, sent } = fakeStore(() => ({ status: 'ok', skipped: [] }));
    const outcomes: string[] = [];
    const result = dispatchBulk(store, patches(600), {
      onOutcome: (o) => outcomes.push(o.message),
    });
    expect('chunks' in result && result.chunks).toBe(3);
    expect(sent.map((s) => s.size)).toEqual([250, 250, 100]);
    expect(sent.every((s) => s.op === issueBulkUpdate)).toBe(true);
    if ('outcome' in result) await result.outcome;
    expect(outcomes).toEqual(['Updated 600 issues']);
  });

  it('sends nothing for more than 1,000 issues', () => {
    const { store, sent } = fakeStore(() => ({ status: 'ok', skipped: [] }));
    const result = dispatchBulk(store, patches(1001));
    expect(result).toEqual({ refused: 'Select at most 1,000 issues to change them together.' });
    expect(sent).toEqual([]);
  });

  it('calls refreshServerPart once after a change was confirmed', async () => {
    const { store } = fakeStore(() => ({ status: 'ok', skipped: [] }));
    let refreshed = 0;
    const result = dispatchBulk(store, patches(300), { refreshServerPart: () => (refreshed += 1) });
    if ('outcome' in result) await result.outcome;
    expect(refreshed).toBe(1);
  });

  it('counts a chunk the store would not take as not changed', async () => {
    const store: BulkStore = {
      dispatch: () => {
        throw new Error('The queue is lost.');
      },
    };
    const result = dispatchBulk(store, patches(2));
    const outcome = 'outcome' in result ? await result.outcome : undefined;
    expect(outcome?.kind).toBe('none');
  });
});

describe('bulkAvailability (AC-41)', () => {
  const held = new Set(['a', 'b']);
  const isHeld = (id: string) => held.has(id);

  it('queues a selection of held issues offline', () => {
    expect(bulkAvailability(['a', 'b'], { isHeld, online: false })).toEqual({
      available: true,
      unheld: [],
    });
  });

  it('is unavailable offline for any unheld issue, however many held ones come with it', () => {
    const result = bulkAvailability(['a', 'x', 'b'], { isHeld, online: false });
    expect(result).toEqual({ available: false, hint: 'Available when online', unheld: ['x'] });
  });

  it('is available online and lists the issues to send blind', () => {
    expect(bulkAvailability(['a', 'x'], { isHeld, online: true })).toEqual({
      available: true,
      unheld: ['x'],
    });
  });
});
