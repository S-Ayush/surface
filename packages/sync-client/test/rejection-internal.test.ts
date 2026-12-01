/**
 * PLAN-020 S11, SPEC-020 E35 (the user's decision of 2026-12-01): the server saves an `INTERNAL`
 * result for a move it could not place after a re-space. For the client that is an ordinary
 * rejection: the optimistic move is undone once, shown as failed, never resent, and the changes
 * after it go on. A rename stands in for the move; the queue behaviour that `queue-skipped.test.ts`
 * covers is not relied on here.
 */
import { describe, expect, it, vi } from 'vitest';
import { FakeHub } from './support/hub.js';
import { clientItems, liveStore, serverItems, until } from './support/live.js';
import { DebugItem, id } from './support/models.js';
import { debugRename, debugTouch } from './support/ops.js';

describe('a change the server saved as INTERNAL (E35)', () => {
  it('is undone once, reported as failed, not resent, and the later changes continue', async () => {
    const hub = new FakeHub();
    for (const n of [1, 2]) hub.upsert(n);
    const onRejected = vi.fn();
    const { store } = liveStore(hub, { onRejected });
    await store.start();
    await until(() => store.connection === 'online');
    hub.internalNextRename = true;

    const move = store.dispatch(debugRename, { id: id(1), title: 'Moved' });
    const later = store.dispatch(debugTouch, { id: id(2) });
    expect(store.pool.get(DebugItem, id(1))?.title).toBe('Moved');

    expect(await move).toEqual({
      status: 'rejected',
      error: { code: 'INTERNAL', message: 'Something went wrong on our side. Try again.' },
    });
    // Undone, once, and shown as failed once.
    expect(store.pool.get(DebugItem, id(1))?.title).toBe('Item 1');
    expect(onRejected).toHaveBeenCalledOnce();
    expect(store.rejections).toHaveLength(1);
    // The next change still ran.
    expect((await later).status).toBe('confirmed');
    await until(() => store.pending.length === 0);
    expect(store.pool.get(DebugItem, id(2))?.counter).toBe(3);
    // Never resent: the hub saw the rename's seq once.
    expect(hub.renameSeqs).toHaveLength(1);
    expect(clientItems(store)).toEqual(serverItems(hub));
    await store.close();
  });
});
