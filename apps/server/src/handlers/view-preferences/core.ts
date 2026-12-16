/**
 * The rules of `viewPreference.set` and `.reset` (SPEC-021 §3.6, §4.3; PLAN-021 S5), over a small
 * access interface and the repo, so the unit tests run them on memory fakes
 * (`test/view-preference-handlers.test.ts`, `test/lock-target.test.ts`).
 *
 * A preference belongs to the actor. The order of `setPreference`, and why:
 * 1. item 1 of the scope check on the display (reads only, no lock of ours), so the slow reads
 *    come before the owner's lock and a refused display never locks;
 * 2. the target guard (`personal/lock-target.ts`): the owner's `users` row `FOR NO KEY UPDATE`,
 *    then the one target row `FOR KEY SHARE`, then the locked row read again;
 * 3. the owner's row for the target, found under the lock (so two saves make one row);
 * 4. an update, or an insert and then the cap: the oldest rows beyond 500 go, through the repo, in
 *    this transaction, and never the row just saved.
 * The owner's lock is held from step 2 to commit: about five queries and the repo's flush.
 */
import {
  preferenceColumns,
  VIEW_PREFERENCE_LIMIT,
  type PreferenceKey,
} from '@surface/domain/model';
import type { Actor, ViewState } from '@surface/domain';
import { SurfaceError } from '../../executor/errors.js';
import type { Repo } from '../../sync/repo.js';
import {
  lockOwnerAndTarget,
  type LockTarget,
  type TargetLockAccess,
} from '../personal/lock-target.js';

/** The part of a stored row the rules need: its id (a lookup selects nothing else under the lock). */
export interface PreferenceRow {
  readonly id: string;
}

/** The reads the rules need, in the operation's transaction. */
export interface PreferenceAccess extends TargetLockAccess {
  /** The owner's row for this key, if any. */
  find(userId: string, key: PreferenceKey): Promise<PreferenceRow | undefined>;
  /**
   * Ids of the owner's rows other than `exceptId` that are beyond the newest `keep`, by
   * `updatedAt` then id: the oldest ones, which the cap deletes. The row being saved is never one.
   */
  beyond(userId: string, exceptId: string, keep: number): Promise<string[]>;
}

export type PreferenceRepo = Pick<Repo, 'insert' | 'update' | 'purge' | 'deleteWhere'>;

/**
 * The owner: the user the actor acts for. A session, an API key and an MCP client all act for a
 * user, so they own that user's preferences; only the system actor has none, and is refused.
 */
export function preferenceOwner(actor: Actor): string {
  if (actor.userId === undefined) {
    throw new SurfaceError(
      'FORBIDDEN',
      'Display options belong to a user. The system actor has none.',
    );
  }
  return actor.userId;
}

export interface SetInput {
  readonly actor: Actor;
  readonly userId: string;
  readonly key: PreferenceKey;
  /** What the guard locks for this key. */
  readonly lock: LockTarget;
  /** The error of an unknown target, for a target that is gone or hidden once locked. */
  readonly notFound: () => Error;
  readonly display: ViewState;
  /** The id of a new row: the server's, never the client's (the input has none). */
  readonly newId: string;
  /** Item 1 of the scope check on `display`; throws a refusal. */
  readonly checkDisplay: () => Promise<void>;
}

/**
 * Saves the owner's display for one target: one row per target, however many saves race, and at
 * most 500 rows. Returns nothing: no answer carries a display (SPEC-021 §4.4 item 5).
 */
export async function setPreference(
  access: PreferenceAccess,
  repo: PreferenceRepo,
  input: SetInput,
): Promise<void> {
  const { actor, userId, key } = input;
  await input.checkDisplay();
  await lockOwnerAndTarget(access, { actor, userId }, input.lock, input.notFound);
  const existing = await access.find(userId, key);
  if (existing !== undefined) {
    // A row that already counts towards the cap pushes nothing out.
    await repo.update('ViewPreference', existing.id, { display: input.display });
    return;
  }
  const row = await repo.insert('ViewPreference', {
    id: input.newId,
    userId,
    ...preferenceColumns(key),
    display: input.display,
  });
  // The new row is one of the 500: keep 499 others, delete the rest, the oldest first.
  const oldest = await access.beyond(userId, row.id, VIEW_PREFERENCE_LIMIT - 1);
  if (oldest.length > 0) await repo.deleteWhere('ViewPreference', 'id', oldest);
}

/**
 * Deletes the owner's row for this key. A missing row is not an error. The target was resolved
 * (visible) by the executor; nothing here reads or locks it, because deleting the owner's own row
 * can't leave anything behind.
 */
export async function resetPreference(
  access: PreferenceAccess,
  repo: PreferenceRepo,
  userId: string,
  key: PreferenceKey,
): Promise<void> {
  await access.lockOwner(userId);
  const existing = await access.find(userId, key);
  if (existing !== undefined) await repo.purge('ViewPreference', existing.id);
}
