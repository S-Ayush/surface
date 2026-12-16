/**
 * The project step of the `trash-purge` job (SPEC-033 §4, AC-10): calls `project.expire` as the
 * system actor for every project that may be due. The operation decides again under the lock.
 */
import { RETENTION_HOURS, systemActor } from '@surface/domain';
import type { Pool } from '../db/pool.js';
import type { Executor } from '../executor/execute.js';
import { loggableError } from '../executor/log-error.js';

export interface ProjectExpiryDeps {
  readonly pool: Pool;
  readonly executor: Pick<Executor, 'execute'>;
  readonly clock: () => Date;
  readonly log: { warn(object: object, message: string): void };
  readonly signal?: AbortSignal;
}

export async function expireProjects(deps: ProjectExpiryDeps): Promise<void> {
  const { rows } = await deps.pool.query<{ id: string }>(
    `SELECT p.id FROM projects p JOIN teams t ON t.id = p.lead_team_id
      WHERE (p.deleted_at IS NOT NULL AND p.deleted_at <= $1::timestamptz - make_interval(hours => $2))
         OR (p.deleted_at IS NULL AND p.archived_at IS NULL
             AND coalesce(p.completed_at, p.canceled_at) IS NOT NULL
             AND greatest(p.completed_at, p.canceled_at, p.updated_at)
                 + make_interval(months => t.auto_archive_months) <= $1::timestamptz)
      ORDER BY p.id LIMIT 5000`,
    [deps.clock().toISOString(), RETENTION_HOURS],
  );
  for (const { id } of rows) {
    if (deps.signal?.aborted) return;
    try {
      const result = await deps.executor.execute('project.expire', { project: id }, systemActor());
      if (!result.ok && result.error.code !== 'NOT_FOUND' && result.error.code !== 'CONFLICT') {
        deps.log.warn({ projectId: id, code: result.error.code }, 'could not expire a project');
      }
    } catch (error) {
      deps.log.warn({ projectId: id, err: loggableError(error) }, 'could not expire a project');
    }
  }
}
