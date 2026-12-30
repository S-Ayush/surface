/** `subscription.set` (SPEC-040 §4.2, §6; PLAN-040 S2): follow or stop following an issue. */
import { IssueRef, isSubscribed, subscriptionId } from '@surface/domain';
import { z } from 'zod';
import { defineOperation, type InverseRead } from '../define.js';
import type { StoreRow } from '../optimistic.js';

const text = (row: StoreRow | undefined, field: string): string | undefined => {
  const value = row?.[field];
  return typeof value === 'string' ? value : undefined;
};

/** What the store says now, or undefined when it can't tell. */
function current(store: InverseRead, issueRef: string) {
  const userId = text(store.get('User', 'me'), 'id');
  if (userId === undefined) return undefined;
  const issue = store.get('Issue', issueRef);
  if (issue === undefined) {
    // An issue the store doesn't hold: its subscription row, if there is one, says enough.
    const row = store.find('Subscription', { userId, issueId: issueRef })[0];
    return row === undefined
      ? undefined
      : { userId, issueId: issueRef, row, subscribed: row['active'] === true };
  }
  const issueId = text(issue, 'id');
  const creatorId = text(issue, 'creatorId');
  if (issueId === undefined || creatorId === undefined) return undefined;
  const row = store.find('Subscription', { userId, issueId })[0];
  const subscribed = isSubscribed(
    row === undefined ? undefined : { active: row['active'] === true },
    { creatorId, assigneeId: text(issue, 'assigneeId') ?? null },
    userId,
  );
  return { userId, issueId, row, subscribed };
}

export const subscriptionSet = defineOperation({
  name: 'subscription.set',
  kind: 'mutation',
  domain: 'personal',
  summary: 'Subscribe to or unsubscribe from an issue',
  description:
    'Follows an issue, so its updates reach your inbox, or stops following it. Once you unsubscribe, being assigned or commenting does not subscribe you again.',
  keywords: ['subscribe', 'unsubscribe', 'follow issue'],
  input: z.object({ issue: IssueRef, subscribed: z.boolean() }),
  output: z.object({ issue: z.uuid(), subscribed: z.boolean() }),
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ issue: 'ENG-1', subscribed: true }],
  // Empty: nothing to undo when the state already holds, or the store can't tell.
  inverse: (input, read) => {
    const now = current(read, input.issue);
    return now === undefined || now.subscribed === input.subscribed
      ? []
      : [{ op: 'subscription.set', input: { issue: now.issueId, subscribed: now.subscribed } }];
  },
  optimistic: (store, input) => {
    const now = current(store, input.issue);
    if (now === undefined || now.subscribed === input.subscribed) return;
    const at = store.now.toISOString();
    const id = text(now.row, 'id');
    if (id !== undefined) {
      store.patch('Subscription', id, { active: input.subscribed, updatedAt: at });
      return;
    }
    store.insert('Subscription', {
      id: subscriptionId(now.issueId, now.userId),
      userId: now.userId,
      issueId: now.issueId,
      reason: 'manual',
      active: input.subscribed,
      createdAt: at,
      updatedAt: at,
    });
  },
});
