/**
 * PLAN-022 S6, the client half of AC-12 and E50 to E52 (SPEC-022 §6.2 item 4): a mutation whose
 * operation declares `skips` is kept until its result arrives, whichever of the result and the
 * ack comes first; `onResult` hears each result once, before the next send; an `acked` entry is
 * never rejected; an operation without `skips` behaves as before. A fake server holds every
 * response, so each order is made by hand (`support/skip-queue.ts`).
 */
import { describe, expect, it } from 'vitest';
import { id } from './support/models.js';
import { debugRename, debugTouch } from './support/ops.js';
import {
  Harness,
  OLDER_OPS,
  SKIP_CLIENT,
  debugBulk,
  settleMicrotasks,
  skipsOf,
} from './support/skip-queue.js';

const drain = () => settleMicrotasks(200);

/** Deliver every held response until nothing is held, then let the queue run. */
async function deliverAll(h: Harness): Promise<void> {
  for (let round = 0; round < 20; round += 1) {
    await drain();
    const held = h.server.requests.filter((request) => request.state === 'held');
    if (held.length === 0) return;
    for (const request of held) request.deliver();
  }
}

const bulk = (...flags: boolean[]) => ({
  updates: flags.map((skip, n) => ({ n, ...(skip ? { skip } : {}) })),
});

describe('a result that carries skipped', () => {
  it('result first: the promise waits for the replica, then settles confirmed with skipped, once', async () => {
    const h = new Harness();
    await h.start();
    const input = bulk(false, true);
    const call = h.dispatch(debugBulk, input);
    await drain();
    h.server.requests[0]?.deliver();
    await drain();

    // The response is in; the replica has not reached it. Stored with the commit and its skips.
    expect(call.outcomes).toEqual([]);
    expect(call.results).toEqual([{ status: 'ok', skipped: skipsOf(input) }]);
    expect(h.pendingOf()).toMatchObject([{ seq: 1, state: 'committed' }]);
    expect(await h.stored()).toMatchObject([{ seq: 1, lastSyncId: 101, skipped: skipsOf(input) }]);

    h.deliverAcks();
    await drain();
    expect(call.outcomes).toEqual([{ status: 'confirmed', skipped: skipsOf(input) }]);
    expect(call.results).toHaveLength(1);
    expect(h.pendingOf()).toEqual([]);
    expect(await h.stored()).toEqual([]);
    expect(h.server.appliedCount(SKIP_CLIENT, 1)).toBe(1);
  });

  it('ack first (E50): the layer goes at the ack, the entry and promise stay until the response', async () => {
    const h = new Harness();
    await h.start();
    const input = bulk(false, true, true);
    const call = h.dispatch(debugBulk, input);
    await drain();
    expect(h.live.queue.mutations).toHaveLength(1);

    h.deliverAcks();
    await drain();
    // The replica holds the commit, so no layer; but its skips are not known yet.
    expect(h.live.queue.mutations).toEqual([]);
    expect(h.pendingOf()).toMatchObject([{ seq: 1, state: 'acked' }]);
    expect(call.outcomes).toEqual([]);
    expect(call.results).toEqual([]);
    expect(await h.stored()).toMatchObject([{ seq: 1, acked: true }]);

    h.server.requests[0]?.deliver();
    await drain();
    expect(call.outcomes).toEqual([{ status: 'confirmed', skipped: skipsOf(input) }]);
    // `onResult` first, then the promise: a handler can still change what is not sent.
    expect(call.events).toEqual(['result', 'settled']);
    expect(call.results).toEqual([{ status: 'ok', skipped: skipsOf(input) }]);
    expect(h.pendingOf()).toEqual([]);
    expect(await h.stored()).toEqual([]);
  });

  it('ack and response in the same turn: one result, one settle', async () => {
    const h = new Harness();
    await h.start();
    const call = h.dispatch(debugBulk, bulk(true, false));
    await drain();
    h.server.requests[0]?.deliver();
    h.deliverAcks();
    await drain();
    expect(call.outcomes).toHaveLength(1);
    expect(call.results).toHaveLength(1);
    expect(h.pendingOf()).toEqual([]);
  });

  it('a lost response after the ack: the entry is sent again and the replay settles it (E50)', async () => {
    const h = new Harness();
    await h.start();
    const input = bulk(true, false);
    const call = h.dispatch(debugBulk, input);
    await drain();
    h.deliverAcks();
    h.server.requests[0]?.lose();
    await drain();
    expect(h.pendingOf()).toMatchObject([{ state: 'acked' }]);

    h.live.timers.advance(120_000);
    await drain();
    expect(h.server.requests.map((request) => request.seqs)).toEqual([[1], [1]]);
    h.server.requests[1]?.deliver();
    await drain();
    expect(call.outcomes).toEqual([{ status: 'confirmed', skipped: skipsOf(input) }]);
    expect(call.results).toHaveLength(1);
    expect(h.server.appliedCount(SKIP_CLIENT, 1)).toBe(1);
  });

  it('a reload between the ack and the response (E51): sent again, replayed, applied once', async () => {
    const h = new Harness();
    await h.start();
    h.dispatch(debugBulk, bulk(true, false));
    await drain();
    h.deliverAcks();
    await drain();
    expect(await h.stored()).toMatchObject([{ seq: 1, acked: true }]);
    h.server.requests[0]?.lose();

    const reloaded = await h.start();
    await drain();
    // Loaded: not an unsent change, the queue is not idle, and the layer stays until the result
    // and the replica agree (the stored replica may lag the ack).
    expect(h.pendingOf(reloaded)).toMatchObject([{ seq: 1, state: 'acked' }]);
    expect(reloaded.queue.mutations).toHaveLength(1);
    expect(h.server.requests.at(-1)?.seqs).toEqual([1]);

    h.server.requests.at(-1)?.deliver();
    await drain();
    expect(h.pendingOf(reloaded)).toEqual([]);
    expect(await h.stored()).toEqual([]);
    expect(h.server.appliedCount(SKIP_CLIENT, 1)).toBe(1);
  });

  it('every element skipped logs nothing, so no ack comes: the result alone confirms it', async () => {
    const h = new Harness();
    await h.start();
    const input = bulk(true, true);
    const call = h.dispatch(debugBulk, input);
    await drain();
    h.server.requests[0]?.deliver();
    await drain();
    expect(h.server.pendingAcks).toEqual([]);
    expect(call.outcomes).toEqual([{ status: 'confirmed', skipped: skipsOf(input) }]);
    expect(h.pendingOf()).toEqual([]);
  });

  it('a rejected result calls onResult once and rejects the promise', async () => {
    const h = new Harness();
    await h.start();
    const call = h.dispatch(debugBulk, { updates: [{ n: -1 }] });
    await drain();
    h.server.requests[0]?.deliver();
    await drain();
    expect(call.results).toEqual([
      { status: 'rejected', error: { code: 'CONFLICT', message: 'Refused.' } },
    ]);
    expect(call.outcomes).toEqual([
      { status: 'rejected', error: { code: 'CONFLICT', message: 'Refused.' } },
    ]);
    expect(h.live.rejections).toEqual(['CONFLICT']);
    expect(h.pendingOf()).toEqual([]);
  });
});

describe('a result the server no longer has (E52)', () => {
  it('an acked entry is applied, never rejected: confirmed with resultLost and no rollback', async () => {
    const h = new Harness();
    await h.start();
    const call = h.dispatch(debugBulk, bulk(false, true));
    await drain();
    h.deliverAcks();
    h.server.requests[0]?.lose();
    h.server.evict(SKIP_CLIENT, 1);
    await drain();
    h.live.timers.advance(120_000);
    await drain();
    h.server.requests[1]?.deliver();
    await drain();

    expect(call.outcomes).toEqual([{ status: 'confirmed', skipped: [], resultLost: true }]);
    expect(call.results).toEqual([{ status: 'ok', skipped: [], resultLost: true }]);
    expect(h.live.rejections).toEqual([]);
    expect(h.pendingOf()).toEqual([]);
    expect(await h.stored()).toEqual([]);
  });

  it('an acked record loaded after a reload is read the same way', async () => {
    const h = new Harness();
    await h.start();
    h.dispatch(debugBulk, bulk(false));
    await drain();
    h.deliverAcks();
    await drain();
    h.server.requests[0]?.lose();
    h.server.evict(SKIP_CLIENT, 1);

    const reloaded = await h.start();
    await drain();
    h.server.requests.at(-1)?.deliver();
    await drain();
    expect(reloaded.rejections).toEqual([]);
    expect(h.pendingOf(reloaded)).toEqual([]);
  });

  it('an entry that was not acked keeps today’s reading: the error rejects it', async () => {
    const h = new Harness();
    await h.start();
    const call = h.dispatch(debugBulk, bulk(false));
    await drain();
    h.server.requests[0]?.lose();
    h.server.evict(SKIP_CLIENT, 1);
    await drain();
    h.live.timers.advance(120_000);
    await drain();
    h.server.requests[1]?.deliver();
    await drain();
    expect(call.outcomes).toMatchObject([{ status: 'rejected', error: { code: 'CONFLICT' } }]);
    expect(h.live.rejections).toEqual(['CONFLICT']);
  });

  it('an ok result without skipped for an operation that declares skips settles as lost', async () => {
    const h = new Harness();
    const session = await h.start();
    const call = h.dispatch(debugBulk, bulk(false));
    await drain();
    // The stored result lost its field (an older server): the codec accepts it.
    for (const stored of h.server.clients.get(SKIP_CLIENT)?.results.values() ?? []) {
      if (stored.status === 'ok') delete stored.skipped;
    }
    h.server.requests[0]?.lose();
    await drain();
    session.timers.advance(120_000);
    await drain();
    h.server.requests[1]?.deliver();
    await drain();
    h.deliverAcks();
    await drain();
    expect(call.outcomes).toEqual([{ status: 'confirmed', skipped: [], resultLost: true }]);
  });
});

describe('onResult', () => {
  it('runs before the next send, and may dispatch: the new call goes out after it', async () => {
    const h = new Harness();
    await h.start();
    let requestsAtResult = -1;
    let inner: ReturnType<Harness['dispatch']> | undefined;
    h.dispatch(
      debugTouch,
      { id: id(1) },
      {
        onResult: () => {
          requestsAtResult = h.server.requests.length;
          inner = h.dispatch(debugRename, { id: id(1), title: 'x' });
        },
      },
    );
    await drain();
    h.dispatch(debugTouch, { id: id(2) });
    await drain();
    expect(h.server.requests.map((request) => request.seqs)).toEqual([[1]]);

    h.server.requests[0]?.deliver();
    await drain();
    // At the call the second batch had not been sent; the new call goes out after it, in order.
    expect(requestsAtResult).toBe(1);
    expect(inner?.seq).toBe(3);
    await deliverAll(h);
    const sent = h.server.requests.flatMap((request) => request.seqs);
    expect(sent).toEqual([1, 2, 3]);
    expect(h.server.appliedCount(SKIP_CLIENT, 3)).toBe(1);
  });

  it('a throwing handler stops nothing: the others hear, every promise settles', async () => {
    const h = new Harness();
    await h.start();
    const first = h.dispatch(
      debugTouch,
      { id: id(1) },
      {
        onResult: () => {
          throw new Error('handler bug');
        },
      },
    );
    const second = h.dispatch(debugBulk, bulk(true, false));
    await deliverAll(h);
    h.deliverAcks();
    await deliverAll(h);
    expect(first.outcomes).toEqual([{ status: 'confirmed' }]);
    expect(second.outcomes).toEqual([{ status: 'confirmed', skipped: skipsOf(bulk(true, false)) }]);
    expect(second.results).toHaveLength(1);
    expect(h.pendingOf()).toEqual([]);
  });

  it('a handler that closes the queue leaves the others settled and nothing sent afterwards', async () => {
    const h = new Harness();
    await h.start();
    const call = h.dispatch(debugBulk, bulk(true, false), {
      onResult: () => void h.live.queue.stop(),
    });
    await drain();
    h.dispatch(debugTouch, { id: id(1) });
    await drain();
    h.server.requests[0]?.deliver();
    await drain();
    h.deliverAcks();
    await drain();
    expect(call.outcomes).toHaveLength(1);
    expect(h.server.requests).toHaveLength(1);
    expect(h.live.queue.stopped).toBe(true);
  });
});

describe('operations without skips', () => {
  it('settle { status: confirmed } and store only the old fields, ack first or result first', async () => {
    const h = new Harness();
    await h.start();
    const ackFirst = h.dispatch(debugTouch, { id: id(1) });
    await drain();
    h.deliverAcks();
    await drain();
    // No keeping: the ack removes it at once, as before this slice.
    expect(ackFirst.outcomes).toStrictEqual([{ status: 'confirmed' }]);
    expect(ackFirst.results).toStrictEqual([{ status: 'ok', skipped: [] }]);
    expect(h.pendingOf()).toEqual([]);
    // The late response finds nothing to apply: the entry is gone.
    h.server.requests[0]?.deliver();
    await drain();

    const resultFirst = h.dispatch(debugTouch, { id: id(2) });
    await drain();
    h.server.requests[1]?.deliver();
    await drain();
    const [record] = await h.stored();
    expect(Object.keys(record ?? {}).sort()).toEqual(
      ['at', 'clientId', 'input', 'lastSyncId', 'op', 'seq'].sort(),
    );
    expect(h.live.queue.mutations).toHaveLength(1);
    h.deliverAcks();
    await drain();
    expect(resultFirst.outcomes).toStrictEqual([{ status: 'confirmed' }]);
  });
});

describe('records from storage', () => {
  it('an operation the registry no longer has, and a bad skipped field, still load and finish', async () => {
    const h = new Harness();
    await h.start();
    const at = new Date(0).toISOString();
    await h.storage.writeQueue({
      clientId: SKIP_CLIENT,
      owner: 'tab-1',
      nextSeq: 2,
      put: [
        {
          clientId: SKIP_CLIENT,
          seq: 1,
          op: 'debug.bulk',
          input: bulk(false),
          at,
          acked: true,
          // Not what this code writes: dropped, while the record itself is kept.
          skipped: 'garbage' as never,
        },
      ],
    });
    const reloaded = await h.start({ registry: OLDER_OPS });
    await drain();
    expect(h.pendingOf(reloaded)).toMatchObject([{ seq: 1, op: 'debug.bulk', state: 'acked' }]);
    expect(reloaded.queue.mutations).toEqual([]);

    h.server.requests.at(-1)?.deliver();
    await drain();
    h.deliverAcks();
    await drain();
    expect(h.pendingOf(reloaded)).toEqual([]);
  });
});

describe('SEQ_GAP after a restore', () => {
  it('an acked entry the server lost is renumbered, loses acked, and is sent again', async () => {
    const h = new Harness();
    await h.start();
    const first = h.dispatch(debugTouch, { id: id(1) });
    await deliverAll(h);
    h.deliverAcks();
    await drain();
    expect(first.outcomes).toHaveLength(1);

    const input = bulk(false, true);
    const second = h.dispatch(debugBulk, input);
    await drain();
    h.deliverAcks();
    h.server.requests.at(-1)?.lose();
    await drain();
    expect(h.pendingOf()).toMatchObject([{ seq: 2, state: 'acked' }]);

    // The database was restored from before both: the server knows nothing of this client.
    h.server.clients.clear();
    h.server.applied.clear();
    h.live.timers.advance(120_000);
    await drain();
    expect(h.pendingOf().map((view) => [view.seq, view.state === 'acked'])).toEqual([[1, false]]);
    expect(h.live.queue.mutations).toHaveLength(1);

    await deliverAll(h);
    h.deliverAcks();
    await deliverAll(h);
    expect(second.outcomes).toEqual([{ status: 'confirmed', skipped: skipsOf(input) }]);
    expect(h.server.appliedCount(SKIP_CLIENT, 1)).toBe(1);
  });
});
