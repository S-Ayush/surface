// SPEC-071 AC-8, §4.5: the prune job's batches, against a fake connection.
import { describe, expect, it } from 'vitest';
import { AUDIT_PRUNE_BATCH, auditPruneJob } from '../src/audit/prune.js';

const NOW = new Date('2026-12-30T00:00:00Z');

function db(counts: number[]) {
  const calls: unknown[][] = [];
  return {
    calls,
    query: (_text: string, values: unknown[]) => {
      calls.push(values);
      return Promise.resolve({ rowCount: counts[calls.length - 1] ?? 0 });
    },
  };
}

describe('audit-prune', () => {
  it('deletes entries older than 365 days until a batch is short', async () => {
    const fake = db([AUDIT_PRUNE_BATCH, 7]);
    const job = auditPruneJob(
      { name: 'audit-prune', cron: '7 4 * * *' },
      { db: fake, clock: () => NOW },
    );
    expect(await job.run()).toEqual({ done: AUDIT_PRUNE_BATCH + 7, skipped: 0, failed: 0 });
    expect(fake.calls).toEqual([
      [new Date('2025-12-30T00:00:00Z')],
      [new Date('2025-12-30T00:00:00Z')],
    ]);
  });

  it('stops when its signal aborts', async () => {
    const fake = db([AUDIT_PRUNE_BATCH]);
    const job = auditPruneJob(
      { name: 'audit-prune', cron: '7 4 * * *' },
      { db: fake, clock: () => NOW },
    );
    expect(await job.run(AbortSignal.abort())).toMatchObject({ done: 0 });
    expect(fake.calls).toEqual([]);
  });
});
