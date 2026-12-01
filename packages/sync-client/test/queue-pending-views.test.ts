/**
 * PLAN-022 S6: everything that reads the queue's entries when one is `acked` and waits for its
 * result (SPEC-022 §6.2 item 4, clarified 2026-11-30). The server has the change, so it is not
 * "not sent yet" (the badge, the sign-out warning, the issue page); the queue is not idle until
 * the result arrives (`isIdle`, `#adopt` and `#queueLost` read `pending.length`).
 */
import { describe, expect, it } from 'vitest';
import { pendingCountOf } from '../src/inspect.js';
import type { PendingView } from '../src/queue.js';
import type { SyncStore } from '../src/store.js';
import { FakeHub } from './support/hub.js';
import { keptMemoryStorage, liveStore, until } from './support/live.js';
import { debugBulk, Harness, SKIP_CLIENT, settleMicrotasks } from './support/skip-queue.js';

const drain = () => settleMicrotasks(200);
const input = { updates: [{ n: 1 }, { n: 2, skip: true }] };

describe('an acked entry in the queue', () => {
  it('is listed as acked, keeps the queue non-idle, and is resent only when loaded from storage', async () => {
    const h = new Harness();
    await h.start();
    h.dispatch(debugBulk, input);
    await drain();
    h.deliverAcks();
    await drain();

    // What `isIdle`, `#adopt` and `#queueLost` read: the entry is still there, so the queue
    // is never replaced or dropped while a promise waits for its result.
    expect(h.live.queue.pending).toHaveLength(1);
    expect(h.live.queue.pending[0]?.state).toBe('acked');
    // One request so far: the ack did not make this session send it again.
    expect(h.server.requests).toHaveLength(1);

    // Loaded from storage (a reload): sent once more, and the server replays it.
    const reloaded = await h.start();
    await drain();
    expect(h.server.requests.map((request) => request.seqs)).toEqual([[1], [1]]);
    expect(h.pendingOf(reloaded)[0]?.state).toBe('acked');
    expect(h.server.appliedCount(SKIP_CLIENT, 1)).toBe(1);
  });

  it('is not in the badge count (pendingCountOf), but a committed or unsent one is', () => {
    const view = (state: PendingView['state'], seq: number): PendingView => ({
      seq,
      op: 'debug.bulk',
      at: '2026-12-01T00:00:00.000Z',
      state,
    });
    const store = {
      pending: [view('acked', 1), view('queued', 2), view('sent', 3), view('committed', 4)],
    } as unknown as SyncStore;
    expect(pendingCountOf(store)).toBe(3);
  });

  it('is not counted by countPending, own or in another tab’s record', async () => {
    const hub = new FakeHub();
    hub.upsert(1);
    const memory = keptMemoryStorage();
    const { store } = liveStore(hub, { connectStorage: memory.connect });
    await store.start();
    await until(() => store.connection === 'online');
    const other = '0190f4c4-0000-7000-8000-0000000000b2';
    const storage = memory.kept.storage;
    expect(storage).toBeDefined();
    await storage?.claimQueue({
      owner: 'tab-x',
      now: 0,
      leaseUntil: 15_000,
      clientId: other,
      fresh: other,
    });
    const record = (seq: number, more: object = {}) => ({
      clientId: other,
      seq,
      op: 'debug.bulk',
      input: input,
      at: '2026-12-01T00:00:00.000Z',
      ...more,
    });
    await storage?.writeQueue({
      clientId: other,
      owner: 'tab-x',
      nextSeq: 4,
      put: [record(1), record(2, { acked: true }), record(3, { lastSyncId: 500 })],
    });
    // Only the unsent one: the acked record is applied, the committed one already was.
    expect(await store.countPending()).toBe(1);
    await store.close();
  });
});
