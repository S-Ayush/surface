// Who follows what, from the replica, and the one change to it (SPEC-040 §4.2, §7).
import { isSubscribed } from '@surface/domain';
import { Issue, Subscription } from '@surface/domain/model';
import { subscriptionSet } from '@surface/operations';
import type { ReadonlyPool, SyncStore } from '@surface/sync-client';
import { toast } from '@surface/ui';
import { submitMutation, toastIfFailed } from '../teams/submit.js';

/**
 * Whether `userId` follows the issue. An issue the device doesn't hold is known only by its
 * subscription row (the device holds the person's own); undefined without one, or when deleted.
 */
export function followsIssue(
  pool: ReadonlyPool,
  userId: string,
  issueId: string,
): boolean | undefined {
  const issue = pool.get(Issue, issueId);
  if (issue !== undefined && issue.deletedAt !== null) return undefined;
  const row = pool.all(Subscription).find((s) => s.userId === userId && s.issueId === issueId);
  return issue === undefined ? row?.active : isSubscribed(row, issue, userId);
}

/**
 * What a press does to these issues: all become subscribed unless all already are (SPEC-040 §7).
 * `changes` are the ones that differ. Undefined when the device holds none of them.
 */
export function subscriptionPlan(
  pool: ReadonlyPool,
  userId: string,
  ids: readonly string[],
): { readonly subscribed: boolean; readonly changes: readonly string[] } | undefined {
  const states = ids.flatMap((id) => {
    const follows = followsIssue(pool, userId, id);
    return follows === undefined ? [] : [{ id, follows }];
  });
  if (states.length === 0) return undefined;
  const subscribed = !states.every((state) => state.follows);
  return {
    subscribed,
    changes: states.filter((state) => state.follows !== subscribed).map((state) => state.id),
  };
}

export function setSubscribed(store: SyncStore, ids: readonly string[], subscribed: boolean): void {
  for (const issue of ids) {
    void submitMutation(store, subscriptionSet, { issue, subscribed }).then(toastIfFailed);
  }
}

/** The key's action, with a line saying what happened: a list row shows no subscription state. */
export function toggleSubscription(store: SyncStore, userId: string, ids: readonly string[]): void {
  const plan = subscriptionPlan(store.pool, userId, ids);
  if (plan === undefined) return;
  setSubscribed(store, plan.changes, plan.subscribed);
  const count = plan.changes.length;
  const what = count === 1 ? '' : ` to ${String(count)} issues`;
  toast({
    message: plan.subscribed
      ? `Subscribed${what}`
      : `Unsubscribed${count === 1 ? '' : ` from ${String(count)} issues`}`,
  });
}
