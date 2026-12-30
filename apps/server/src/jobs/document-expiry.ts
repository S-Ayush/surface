/**
 * The document step of the `trash-purge` job (SPEC-043 §4.3): calls `document.expire` as the
 * system actor for every document that may be due. The operation decides again under the lock.
 */
import { RETENTION_HOURS, systemActor } from '@surface/domain';
import type { Pool } from '../db/pool.js';
import type { Executor } from '../executor/execute.js';
import { loggableError } from '../executor/log-error.js';

export interface DocumentExpiryDeps {
  readonly pool: Pool;
  readonly executor: Pick<Executor, 'execute'>;
  readonly clock: () => Date;
  readonly log: { warn(object: object, message: string): void };
  readonly signal?: AbortSignal;
}

export async function expireDocuments(deps: DocumentExpiryDeps): Promise<void> {
  const { rows } = await deps.pool.query<{ id: string }>(
    `SELECT id FROM documents
      WHERE deleted_at IS NOT NULL AND deleted_at <= $1::timestamptz - make_interval(hours => $2)
      ORDER BY id LIMIT 5000`,
    [deps.clock().toISOString(), RETENTION_HOURS],
  );
  for (const { id } of rows) {
    if (deps.signal?.aborted) return;
    try {
      const result = await deps.executor.execute(
        'document.expire',
        { document: id },
        systemActor(),
      );
      if (!result.ok && result.error.code !== 'NOT_FOUND' && result.error.code !== 'CONFLICT') {
        deps.log.warn({ documentId: id, code: result.error.code }, 'could not expire a document');
      }
    } catch (error) {
      deps.log.warn({ documentId: id, err: loggableError(error) }, 'could not expire a document');
    }
  }
}
