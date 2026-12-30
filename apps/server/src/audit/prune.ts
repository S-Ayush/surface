/**
 * The daily `audit-prune` job (SPEC-071 §4.5): deletes entries older than a year, 5,000 at a time
 * so no statement holds its locks for long. The only delete of `audit_log`.
 */
import { AUDIT_RETENTION_DAYS } from '@surface/domain';
import type { DailyJob, DailySchedule } from '../jobs/daily-batch.js';

export const AUDIT_PRUNE_BATCH = 5_000;

export interface PruneDb {
  query(text: string, values: unknown[]): Promise<{ readonly rowCount: number | null }>;
}

export async function pruneAuditLog(db: PruneDb, now: Date, signal?: AbortSignal): Promise<number> {
  const before = new Date(now.getTime() - AUDIT_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  let total = 0;
  while (signal?.aborted !== true) {
    const { rowCount } = await db.query(
      `DELETE FROM audit_log WHERE id IN (
         SELECT id FROM audit_log WHERE occurred_at < $1
          ORDER BY occurred_at, id LIMIT ${AUDIT_PRUNE_BATCH})`,
      [before],
    );
    total += rowCount ?? 0;
    if ((rowCount ?? 0) < AUDIT_PRUNE_BATCH) break;
  }
  return total;
}

export function auditPruneJob(
  schedule: DailySchedule,
  { db, clock }: { readonly db: PruneDb; readonly clock: () => Date },
): DailyJob {
  return {
    schedule,
    async run(signal) {
      const done = await pruneAuditLog(db, clock(), signal);
      return { done, skipped: 0, failed: 0 };
    },
  };
}
