/**
 * The `cycles-tick` job (SPEC-032 §4.3, ADR-0037): every 5 minutes, for each team with cycles on,
 * calls `cycle.tick` as the system actor until the team has nothing left to do. Each call is one
 * bounded transaction, and every step is idempotent, so a run that stops half way is continued by
 * the next one.
 */
import { systemActor } from '@surface/domain';
import type { Pool } from '../db/pool.js';
import type { Executor } from '../executor/execute.js';
import { loggableError } from '../executor/log-error.js';

/** Calls per team and run. 40 calls roll 20,000 issues at 500 each; the next run takes the rest. */
export const TICKS_PER_TEAM = 40;

export interface CyclesTickDeps {
  readonly teams: () => Promise<readonly string[]>;
  readonly executor: Pick<Executor, 'execute'>;
  readonly log: { warn(object: object, message: string): void };
  readonly signal?: AbortSignal;
}

export function cycleTeams(pool: Pool): () => Promise<readonly string[]> {
  return async () => {
    const { rows } = await pool.query<{ id: string }>(
      'SELECT id FROM teams WHERE cycles_enabled ORDER BY id',
    );
    return rows.map((row) => row.id);
  };
}

export async function cyclesTick(deps: CyclesTickDeps): Promise<{ failed: number }> {
  let failed = 0;
  for (const teamId of await deps.teams()) {
    for (let call = 0; call < TICKS_PER_TEAM; call += 1) {
      if (deps.signal?.aborted) return { failed };
      try {
        const result = await deps.executor.execute('cycle.tick', { team: teamId }, systemActor());
        if (!result.ok) {
          // One team's failure doesn't stop the others; the next run tries it again.
          failed += 1;
          deps.log.warn(
            { teamId, code: result.error.code },
            'cycles-tick could not advance a team',
          );
          break;
        }
        const output = result.result;
        if (
          typeof output !== 'object' ||
          output === null ||
          !('more' in output) ||
          output.more !== true
        )
          break;
      } catch (error) {
        failed += 1;
        deps.log.warn({ teamId, err: loggableError(error) }, 'cycles-tick failed on a team');
        break;
      }
    }
  }
  return { failed };
}
