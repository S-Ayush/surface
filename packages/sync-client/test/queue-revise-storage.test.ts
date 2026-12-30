/**
 * PLAN-022 S8 (SPEC-022 §4.3, E53): `revise` against storage that closes, crashes, fails, is
 * taken over by another tab, or is IndexedDB. What it answers matches what storage holds.
 */
import { describe, expect, it, vi } from 'vitest';
import { id, TEST_MODELS } from './support/models.js';
import { debugRename } from './support/ops.js';
import { Harness, SKIP_CLIENT, settleMicrotasks, type Dispatched } from './support/skip-queue.js';
import { BACKENDS, uniqueName } from './support/storage.js';

const drain = () => settleMicrotasks(200);

/** Two calls dispatched offline, then the storage gated. */
async function gated(titles: readonly string[] = ['a', 'b']) {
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
  h.storage.gated = true;
  return { h, calls, first: keys[0] ?? '' };
}

const stored = async (h: Harness) =>
  (await h.stored()).map((r) => [r.seq, (r.input as { title: string }).title]);

describe('revise and storage', () => {
  it.each([
    [
      'a changed input',
      { id: id(1), title: 'A' },
      [
        [1, 'A'],
        [2, 'b'],
      ],
    ],
    ['a withdrawal', null, [[1, 'b']]],
  ])('says ok for %s written while the queue closes', async (_, input, after) => {
    const { h, first } = await gated();
    const revised = h.live.queue.revise(first, input);
    await drain();
    const closing = h.live.queue.stop();
    await h.storage.flush();
    await closing;
    await expect(revised).resolves.toBe('ok');
    expect(await stored(h)).toEqual(after);
  });

  it('leaves the call as it was when the tab dies before the write lands', async () => {
    const { h, first } = await gated();
    void h.live.queue.revise(first, null);
    await drain();
    h.storage.crash();
    h.storage.gated = false;
    await h.start();
    await drain();
    expect(h.server.appliedCount(SKIP_CLIENT, 1)).toBe(1);
    expect(h.server.appliedCount(SKIP_CLIENT, 2)).toBe(1);
  });

  it('sends what was written when the tab dies after the write landed', async () => {
    const { h, first } = await gated();
    void h.live.queue.revise(first, null);
    await h.storage.flush();
    h.storage.gated = false;
    await h.start();
    await drain();
    expect(await stored(h)).toEqual([[1, 'b']]);
    expect(h.server.appliedCount(SKIP_CLIENT, 2)).toBe(0);
  });

  it('refuses once another tab has taken the queue over (fenced)', async () => {
    const { h, first } = await gated();
    const before = h.live;
    h.storage.gated = false;
    await h.start();
    before.queue.setOnline(false);
    await expect(before.queue.revise(first, null)).resolves.toBe('refused');
    expect(await stored(h)).toEqual([
      [1, 'a'],
      [2, 'b'],
    ]);
  });

  it.each(BACKENDS.filter((backend) => backend.name !== 'memory'))(
    'stores a change and a withdrawal for the next tab to send ($name)',
    async (backend) => {
      const storage = await backend.open(
        uniqueName('revise'),
        TEST_MODELS.map((model) => model.name),
      );
      const h = new Harness(storage);
      await h.start();
      h.live.queue.setOnline(false);
      const keys: string[] = [];
      for (const [at, title] of ['a', 'b', 'c'].entries()) {
        h.dispatch(
          debugRename,
          { id: id(at + 1), title },
          { onQueued: (key) => keys.push(key.localKey) },
        );
      }
      await vi.waitFor(() => expect(keys).toHaveLength(3));
      await expect(h.live.queue.revise(keys[0] ?? '', null)).resolves.toBe('ok');
      await expect(h.live.queue.revise(keys[2] ?? '', { id: id(3), title: 'C' })).resolves.toBe(
        'ok',
      );
      expect(await stored(h)).toEqual([
        [1, 'b'],
        [2, 'C'],
      ]);
      await h.live.queue.stop();
      await h.start();
      await vi.waitFor(() => expect(h.server.requests).toHaveLength(1));
      h.server.requests[0]?.deliver();
      expect(h.server.appliedCount(SKIP_CLIENT, 1)).toBe(1);
      expect(h.server.appliedCount(SKIP_CLIENT, 2)).toBe(1);
      expect(h.server.appliedCount(SKIP_CLIENT, 3)).toBe(0);
    },
  );

  it('refuses a call another tab left behind (adopted)', async () => {
    const { h, first } = await gated();
    h.storage.gated = false;
    await h.live.queue.stop();
    const next = await h.start();
    next.queue.setOnline(false);
    await expect(next.queue.revise(first, null)).resolves.toBe('refused');
  });
});
