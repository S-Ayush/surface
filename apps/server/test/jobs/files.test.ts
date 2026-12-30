// SPEC-072 AC-10: the jobs that unlink uploads stay out of a backup's way.
import type { PoolClient } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { unlessBackingUp } from '../../src/backup/store.js';
import type { Pool } from '../../src/db/pool.js';

function pool(locked: boolean) {
  const queries: string[] = [];
  const release = vi.fn();
  const client = {
    on: () => client,
    off: () => client,
    query: (text: string) => {
      queries.push(text);
      return Promise.resolve({ rows: [{ locked }] });
    },
    release,
  };
  return {
    queries,
    release,
    pool: { connect: () => Promise.resolve(client as unknown as PoolClient) } as unknown as Pool,
  };
}

describe('files-cleanup and files-sweep', () => {
  it('skip while a backup runs', async () => {
    const held = pool(false);
    const run = vi.fn(() => Promise.resolve('ran'));
    expect(await unlessBackingUp(held.pool, run)).toBeUndefined();
    expect(run).not.toHaveBeenCalled();
    expect(held.release).toHaveBeenCalledWith(true);
  });

  it('run otherwise, holding the lock shared until they end', async () => {
    const free = pool(true);
    expect(await unlessBackingUp(free.pool, () => Promise.resolve(free.queries.length))).toBe(1);
    expect(free.queries[0]).toContain('pg_try_advisory_lock_shared');
    expect(free.queries.at(-1)).toContain('pg_advisory_unlock_all');
    expect(free.release).toHaveBeenCalledWith(true);
  });
});
