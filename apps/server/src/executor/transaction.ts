/**
 * One executor transaction (SPEC-003 §6 steps 6 and 12, E5).
 *
 * - Queries run `REPEATABLE READ READ ONLY`: one snapshot for resolution and handler, and any
 *   write fails (AC-4, E3).
 * - Mutations run `READ COMMITTED`: concurrent updates of a row wait for its lock and the last
 *   write wins, which is the field-level rule of sync-protocol §5. Handlers that read, then
 *   write based on what they read, lock the rows they depend on (`SELECT … FOR UPDATE`).
 * - Serialization failures and deadlocks roll back and rerun `fn` from scratch, up to
 *   `retries` times with jitter, then become `CONFLICT`.
 * - `RespaceNeeded` (SPEC-020 §4.3 item 6) rolls back and reruns `fn` once with `{respace: true}`:
 *   no backoff, outside `retries`, and the mode stays on for every later attempt of the call. A
 *   second one in re-space mode is a bug (`INTERNAL`).
 */
import { setTimeout as sleep } from 'node:timers/promises';
import type { PoolClient } from 'pg';
import type { Pool } from '../db/pool.js';
import { RespaceNeeded, SurfaceError } from './errors.js';
import type { RetryCause } from './metrics.js';

export interface TransactionOptions {
  readonly readOnly: boolean;
  /** Extra attempts after a serialization failure or deadlock. */
  readonly retries: number;
  /** Milliseconds to wait before retry `attempt` (1-based). */
  readonly backoff: (attempt: number) => number;
  /**
   * Called on every detected failure of a cause, the final attempt that ends as `CONFLICT`
   * included (SPEC-022 §6.2 item 5). Its errors are swallowed: counting never changes the outcome.
   */
  readonly onRetryCause?: (cause: RetryCause) => void;
}

/** 40001 serialization_failure, 40P01 deadlock_detected. */
const RETRYABLE = new Set(['40001', '40P01']);

/** 10–50 ms, growing with the attempt. Jitter only: no security relevance. */
export function jitterBackoff(attempt: number): number {
  return attempt * (10 + Math.floor(Math.random() * 40));
}

/** What an attempt is told: `respace` once the call has been rerun for `RespaceNeeded`. */
export interface TransactionAttempt {
  readonly respace: boolean;
}

export async function inTransaction<T>(
  pool: Pool,
  options: TransactionOptions,
  fn: (client: PoolClient, attempt: TransactionAttempt) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  // The call's state, not one attempt's: a 40001 after the re-space rerun reruns in it too.
  let respace = false;
  try {
    let attempt = 0;
    for (;;) {
      try {
        await client.query(
          options.readOnly
            ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'
            : 'BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE',
        );
      } catch (error) {
        // A connection that can't even BEGIN is unusable: destroy it.
        broken = error instanceof Error ? error : new Error(String(error));
        throw error;
      }
      try {
        const result = await fn(client, { respace });
        await client.query('COMMIT');
        return result;
      } catch (error) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          // The connection is unusable; destroy it instead of returning it to the pool.
          broken =
            rollbackError instanceof Error ? rollbackError : new Error(String(rollbackError));
          throw error;
        }
        if (error instanceof RespaceNeeded) {
          if (respace) throw new Error('A call asked for a re-space twice.', { cause: error });
          respace = true;
          // Not a retry: no backoff, and `attempt` stays, so the 40001/40P01 budget is untouched.
          countCause(options.onRetryCause, 'respace');
          continue;
        }
        if (!isRetryable(error)) throw error;
        countRetry(options.onRetryCause, error);
        if (attempt >= options.retries) {
          throw new SurfaceError(
            'CONFLICT',
            'This changed at the same time as another update. Try again.',
          );
        }
        attempt += 1;
        await sleep(options.backoff(attempt));
      }
    }
  } finally {
    client.release(broken);
  }
}

function countRetry(onRetryCause: TransactionOptions['onRetryCause'], error: unknown): void {
  countCause(onRetryCause, postgresCode(error) === '40P01' ? 'deadlock' : 'serialization');
}

function countCause(onRetryCause: TransactionOptions['onRetryCause'], cause: RetryCause): void {
  if (onRetryCause === undefined) return;
  try {
    onRetryCause(cause);
  } catch {
    // A broken counter must not fail or repeat the operation.
  }
}

export function isRetryable(error: unknown): boolean {
  const code = postgresCode(error);
  return code !== undefined && RETRYABLE.has(code);
}

/** The Postgres SQLSTATE of an error, looking through wrappers (Drizzle sets `cause`). */
export function postgresCode(error: unknown): string | undefined {
  for (let e: unknown = error; typeof e === 'object' && e !== null; e = Reflect.get(e, 'cause')) {
    const code: unknown = Reflect.get(e, 'code');
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return code;
  }
  return undefined;
}

/** Runs `fn` in one read-write transaction on one connection, and resolves to its result. */
export type WithTransaction = <T>(fn: (client: PoolClient) => Promise<T>) => Promise<T>;

/**
 * Transactions for routes outside the executor (sign-in, magic link, reset; PLAN-001 S4), so a
 * route's writes and the email it queues (`EmailOutbox.enqueue(client, …)`) commit or roll back
 * together. Like the executor's: `READ COMMITTED`, a serialization failure or deadlock reruns
 * `fn`, so `fn` must have no effect outside the transaction.
 */
export function transactionRunner(
  pool: Pool,
  options: Partial<Omit<TransactionOptions, 'readOnly'>> = {},
): WithTransaction {
  const settings: TransactionOptions = {
    readOnly: false,
    retries: options.retries ?? 3,
    backoff: options.backoff ?? jitterBackoff,
  };
  return (fn) => inTransaction(pool, settings, fn);
}
