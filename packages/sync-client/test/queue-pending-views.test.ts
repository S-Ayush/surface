/**
 * PLAN-022 S6: everything that reads the queue's entries when one is `acked` and waits for its
 * result (SPEC-022 §6.2 item 4, clarified 2026-11-30). The server has the change, so it is not
 * "not sent yet" (the badge, the sign-out warning, the issue page); the queue is not idle until
 * the result arrives (`isIdle`, `#adopt` and `#queueLost` read `pending.length`).
 */
import { afterAll, describe, expect, it } from 'vitest';
import { pendingCountOf } from '../src/inspect.js';
import type { PendingView } from '../src/queue.js';
import type { SocketFactory } from '../src/socket.js';
import { IndexedDbStorage } from '../src/storage/indexeddb.js';
import { replicaName } from '../src/storage/open.js';
import type { PendingRecord } from '../src/storage/types.js';
import type { SyncStore } from '../src/store.js';
import { FakeHub } from './support/hub.js';
import { idle, keptMemoryStorage, liveStore, until } from './support/live.js';
import { TEST_MODELS, USER_ID } from './support/models.js';
import {
  debugBulk,
  Harness,
  SKIP_CLIENT,
  SKIP_OPS,
  settleMicrotasks,
} from './support/skip-queue.js';
import { closePorts, connectViaRpc, uniqueName } from './support/storage.js';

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

/*
 * A real store in lease mode (no Web Locks), over fake-indexeddb: an acked entry loaded from
 * storage is the tab's own queue, so `countPending`, the idle check of the lease renewal
 * (`isIdle`, which decides `#adopt`) and `#queueLost` all read it (SPEC-022 §6.2 item 4).
 */
const TAB_A = '0190f4c4-0000-7000-8000-00000000000a';
const TAB_B = '0190f4c4-0000-7000-8000-00000000000b';
const TAB_C = '0190f4c4-0000-7000-8000-00000000000c';
const NOW = 1_000_000;
const AT = '2026-12-01T00:00:00.000Z';

afterAll(closePorts);

const refusing: SocketFactory = () => {
  throw new Error('refused');
};

const ackedRecord = (clientId: string): PendingRecord => ({
  clientId,
  seq: 1,
  op: 'debug.bulk',
  input,
  at: AT,
  acked: true,
});

/** A queue another tab left, its lease ended, with `records` waiting. */
async function leave(
  workspaceId: string,
  clientId: string,
  records: PendingRecord[],
  owner = 'gone',
): Promise<void> {
  const storage = await IndexedDbStorage.open(
    replicaName(workspaceId, USER_ID),
    TEST_MODELS.map((model) => model.name),
  );
  try {
    await storage.claimQueue({ owner, now: 0, leaseUntil: 0, clientId, fresh: clientId });
    await storage.writeQueue({ clientId, owner, nextSeq: records.length + 1, put: records });
  } finally {
    await storage.close();
  }
}

async function queueOf(workspaceId: string) {
  const storage = await IndexedDbStorage.open(
    replicaName(workspaceId, USER_ID),
    TEST_MODELS.map((model) => model.name),
  );
  try {
    return await storage.readQueue();
  } finally {
    await storage.close();
  }
}

function leaseStore(workspaceId: string, clientId: string) {
  const hub = new FakeHub();
  hub.upsert(1);
  return liveStore(hub, {
    workspaceId,
    clientId,
    connectStorage: connectViaRpc,
    locks: null,
    clock: () => NOW,
    operations: SKIP_OPS,
    connection: { socket: refusing },
  });
}

describe('a tab’s own acked entry, read by the store', () => {
  it('is in the badge and sign-out counts as nothing, while the store still holds it', async () => {
    const workspaceId = uniqueName('ws');
    await leave(workspaceId, TAB_A, [ackedRecord(TAB_A)]);
    const { store } = leaseStore(workspaceId, TAB_B);
    await store.start();
    expect(store.clientId).toBe(TAB_A);
    expect(store.pending).toMatchObject([{ seq: 1, state: 'acked' }]);
    expect(await store.countPending()).toBe(0);
    expect(pendingCountOf(store)).toBe(0);
    await store.close();
  });

  it('is not idle: the lease renewal never adopts another tab’s queue over it', async () => {
    const workspaceId = uniqueName('ws');
    await leave(workspaceId, TAB_A, [ackedRecord(TAB_A)]);
    const { store, timers } = leaseStore(workspaceId, TAB_B);
    await store.start();
    expect(store.clientId).toBe(TAB_A);
    await leave(workspaceId, TAB_C, [{ ...ackedRecord(TAB_C), acked: undefined }], 'gone-too');

    timers.advance(5_000);
    await idle();
    expect(store.clientId).toBe(TAB_A);
    // Still not claimed: its owner is the tab that left it.
    const { clients } = await queueOf(workspaceId);
    expect(clients.find((client) => client.clientId === TAB_C)?.owner).toBe('gone-too');
    await store.close();
  });

  it('control: an empty queue is idle, so the same renewal does adopt the queue with work', async () => {
    const workspaceId = uniqueName('ws');
    const { store, timers } = leaseStore(workspaceId, TAB_B);
    await store.start();
    expect(store.clientId).toBe(TAB_B);
    await leave(workspaceId, TAB_C, [ackedRecord(TAB_C)]);
    timers.advance(5_000);
    await until(() => store.clientId === TAB_C);
    await store.close();
  });

  it('is not replaced when another tab takes the queue over: the store fails, as with any waiting entry', async () => {
    const workspaceId = uniqueName('ws');
    await leave(workspaceId, TAB_A, [ackedRecord(TAB_A)]);
    const { store, timers } = leaseStore(workspaceId, TAB_B);
    await store.start();
    expect(store.clientId).toBe(TAB_A);
    const storage = await IndexedDbStorage.open(
      replicaName(workspaceId, USER_ID),
      TEST_MODELS.map((model) => model.name),
    );
    await storage.claimQueue({
      owner: 'thief',
      now: NOW,
      leaseUntil: NOW + 15_000,
      clientId: TAB_A,
      fresh: TAB_A,
    });
    await storage.close();

    timers.advance(5_000);
    await until(() => store.status === 'failed');
    expect(store.queueLost).toBe(true);
    await store.close();
  });
});
