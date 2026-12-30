/**
 * PLAN-022 S8 (SPEC-022 §4.3; E53, E12 the queue half): `revise` changes or withdraws only calls
 * that were never sent, and the seqs sent stay consecutive. The property: any sequence of
 * dispatch, revise, withdraw and delivery applies no mutation twice and leaves no gap.
 */
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { id } from './support/models.js';
import { debugRename } from './support/ops.js';
import { Harness, SKIP_CLIENT, settleMicrotasks, type Dispatched } from './support/skip-queue.js';

const drain = () => settleMicrotasks(200);

async function deliverAll(h: Harness): Promise<void> {
  for (let round = 0; round < 30; round += 1) {
    await drain();
    const held = h.server.requests.filter((request) => request.state === 'held');
    if (held.length === 0) return;
    for (const request of held) request.deliver();
  }
}

/** Dispatches while offline, so nothing has been sent. */
async function offline(titles: readonly string[]) {
  const h = new Harness();
  await h.start();
  h.live.queue.setOnline(false);
  const keys: string[] = [];
  const calls: Dispatched[] = titles.map((title, at) =>
    h.dispatch(
      debugRename,
      { id: id(at + 1), title },
      { onQueued: (key) => keys.push(key.localKey) },
    ),
  );
  await drain();
  return { h, keys, calls };
}

const stored = async (h: Harness) =>
  (await h.stored()).map((r) => [r.seq, (r.input as { title: string }).title]);

describe('revise', () => {
  it('changes the input of a call never sent, under the same seq', async () => {
    const { h, keys } = await offline(['a', 'b']);
    await expect(h.live.queue.revise(keys[0] ?? '', { id: id(1), title: 'A' })).resolves.toBe('ok');
    expect(await stored(h)).toEqual([
      [1, 'A'],
      [2, 'b'],
    ]);
  });

  it('withdraws a call and renumbers the later ones, twice in a row (E53)', async () => {
    const { h, keys, calls } = await offline(['a', 'b', 'c']);
    const first = h.live.queue.revise(keys[0] ?? '', null);
    const second = h.live.queue.revise(keys[1] ?? '', null);
    await expect(Promise.all([first, second])).resolves.toEqual(['ok', 'ok']);
    expect(await stored(h)).toEqual([[1, 'c']]);
    await drain();
    expect(calls[0]?.outcomes).toMatchObject([{ status: 'withdrawn' }]);
    h.live.queue.setOnline(true);
    await deliverAll(h);
    expect(h.server.appliedCount(SKIP_CLIENT, 1)).toBe(1);
    expect(h.server.appliedCount(SKIP_CLIENT, 2)).toBe(0);
  });

  it('keeps the seqs consecutive for a call dispatched while a withdrawal writes', async () => {
    const { h, keys } = await offline(['a', 'b']);
    const revised = h.live.queue.revise(keys[0] ?? '', null);
    h.dispatch(debugRename, { id: id(3), title: 'c' });
    await revised;
    await drain();
    expect(await stored(h)).toEqual([
      [1, 'b'],
      [2, 'c'],
    ]);
  });

  it('refuses a call that was sent, an unknown key and an input that does not pass', async () => {
    const { h, keys } = await offline(['a']);
    const key = keys[0] ?? '';
    await expect(h.live.queue.revise('nope', null)).resolves.toBe('refused');
    await expect(h.live.queue.revise(key, { id: 'x' })).resolves.toBe('refused');
    h.live.queue.setOnline(true);
    await drain();
    await expect(h.live.queue.revise(key, null)).resolves.toBe('refused');
    expect(await stored(h)).toEqual([[1, 'a']]);
  });

  const step = fc.oneof(
    fc.constant({ kind: 'dispatch' as const, at: 0 }),
    fc.record({ kind: fc.constant('withdraw' as const), at: fc.nat(8) }),
    fc.record({ kind: fc.constant('revise' as const), at: fc.nat(8) }),
    fc.constant({ kind: 'online' as const, at: 0 }),
    fc.constant({ kind: 'offline' as const, at: 0 }),
    fc.constant({ kind: 'deliver' as const, at: 0 }),
  );

  it('property: every seq sent follows the last, and each applies once', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(step, { maxLength: 20 }), async (steps) => {
        const { h, keys } = await offline([]);
        let n = 0;
        for (const { kind, at } of steps) {
          const key = keys[at % Math.max(keys.length, 1)] ?? 'none';
          if (kind === 'dispatch') {
            n += 1;
            h.dispatch(
              debugRename,
              { id: id(n), title: `t${String(n)}` },
              { onQueued: (k) => keys.push(k.localKey) },
            );
          } else if (kind === 'withdraw') await h.live.queue.revise(key, null);
          else if (kind === 'revise') await h.live.queue.revise(key, { id: id(1), title: 'r' });
          else if (kind === 'online') h.live.queue.setOnline(true);
          else if (kind === 'offline') h.live.queue.setOnline(false);
          else h.server.requests.find((r) => r.state === 'held')?.deliver();
          await drain();
        }
        h.live.queue.setOnline(true);
        await deliverAll(h);
        const seqs = (await h.stored()).map((r) => r.seq);
        expect(seqs).toEqual(seqs.map((_, i) => (seqs[0] ?? 0) + i));
        for (let seq = 1; seq <= n; seq += 1) {
          expect(h.server.appliedCount(SKIP_CLIENT, seq)).toBeLessThanOrEqual(1);
        }
      }),
      propertyParameters({ seed: 20261230, numRuns: 200 }),
    );
  });
});
