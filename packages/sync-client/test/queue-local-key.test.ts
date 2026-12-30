/**
 * PLAN-022 S7 (SPEC-022 §4.3): a queue entry's `localKey` is made at dispatch, stored with the
 * record and kept when the entry is loaded again; a record written before it gets one.
 */
import { describe, expect, it } from 'vitest';
import { Harness, settleMicrotasks } from './support/skip-queue.js';
import { debugRename } from './support/ops.js';
import { id } from './support/models.js';

const drain = () => settleMicrotasks(200);

describe('the local key of a pending mutation', () => {
  it('is given to the caller, listed and stored', async () => {
    const h = new Harness();
    await h.start();
    let key: string | undefined;
    h.live.queue.setOnline(false);
    h.dispatch(debugRename, { id: id(1), title: 'a' }, { onQueued: (k) => (key = k.localKey) });
    await drain();
    expect(key).toMatch(/^[0-9a-f-]{36}$/u);
    expect(h.pendingOf()).toMatchObject([{ localKey: key }]);
    expect(await h.stored()).toMatchObject([{ localKey: key }]);
  });
});
