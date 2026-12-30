// SPEC-072 AC-8, E-10: after a restore's sync reset, every client position is `too_old`. The
// statement itself runs only in Postgres (restore.int.test.ts).
import { randomUUID } from 'node:crypto';
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { pgSyncLogSource } from '../../src/sync/hub-source.js';
import { positionAfterRestore, resetSyncSql } from '../../src/sync/repo.js';

const JUMP = 1_000_000;

/** The database after the reset: an empty `sync_log` and `last` as the position. */
async function catchUp(last: number, since: number) {
  const pool = {
    query<R extends Record<string, unknown>>(text: string) {
      const rows = text.includes('min(sync_id)') ? [{ last: String(last), oldest: null }] : [];
      return Promise.resolve({ rows: rows as unknown as R[] });
    },
  };
  const source = pgSyncLogSource({
    pool,
    listenClient: () => {
      throw new Error('not used');
    },
  });
  const events: string[] = [];
  const request = {
    since,
    upTo: last,
    groups: ['workspace'],
    clientId: randomUUID(),
    pageSize: 10,
  };
  for await (const event of source.catchUp(request)) events.push(event.t);
  return events;
}

describe('the sync reset of a restore', () => {
  it('empties the log and moves past both positions', () => {
    const sql = resetSyncSql(positionAfterRestore(5, 9));
    expect(sql).toContain('TRUNCATE public.sync_log');
    expect(sql).toContain(`GREATEST(last_sync_id + ${JUMP}, ${9 + JUMP})`);
  });

  it('makes every earlier position, and one from beyond, load again', async () => {
    const position = fc.integer({ min: 0, max: 10 * JUMP });
    await fc.assert(
      fc.asyncProperty(position, position, position, async (restored, replaced, since) => {
        // The code that the restore computes the new position with.
        const last = positionAfterRestore(restored, replaced);
        fc.pre(since !== last);
        // A client's position is at most what one of the two databases had handed out, unless
        // the server is new: then it is simply past the head.
        expect(await catchUp(last, since)).toEqual(['too_old']);
      }),
      propertyParameters({ seed: 72, numRuns: 100 }),
    );
  });
});
