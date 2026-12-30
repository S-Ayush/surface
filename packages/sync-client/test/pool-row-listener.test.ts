// What the search index relies on (SPEC-023 §4.1, AC-10): every write that changes what a row
// shows reports it, a removal too, until unsubscribed.
import { DebugItem } from '@surface/domain/model';
import { describe, expect, it } from 'vitest';
import { ObjectPool } from '../src/pool.js';

describe('ObjectPool.onRowChange', () => {
  it('reports base writes, overlays, removals and sweeps', () => {
    const pool = new ObjectPool([DebugItem]);
    const seen: string[] = [];
    const stop = pool.onRowChange((model, id) => seen.push(`${model}:${id}`));
    const row = { id: 'a', title: 'one' };
    pool.applyBase([{ kind: 'upsert', model: 'DebugItem', row }]);
    pool.setOverlay('DebugItem', 'a', null);
    pool.setOverlay('DebugItem', 'a', undefined);
    pool.sweepBase(() => false);
    expect(seen).toEqual(Array(4).fill('DebugItem:a'));
    stop();
    pool.applyBase([{ kind: 'upsert', model: 'DebugItem', row }]);
    expect(seen).toHaveLength(4);
  });
});
