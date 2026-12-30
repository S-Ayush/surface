/**
 * Subscription rules (SPEC-040 §4.1, §4.2; PLAN-040 S1), shared by the server and the client's
 * optimistic code.
 */
import { uuidv5 } from './uuid.js';

export const SUBSCRIPTION_REASONS = [
  'creator',
  'assignee',
  'mention',
  'commenter',
  'manual',
] as const;
export type SubscriptionReason = (typeof SUBSCRIPTION_REASONS)[number];

const SUBSCRIPTION_NAMESPACE = 'c3e9a6b2-1d74-4f8a-9b05-7a2e4d6c8f31';

/** The same id on both sides, so the optimistic row and the server's are one row. */
export function subscriptionId(issueId: string, userId: string): string {
  return uuidv5(`${issueId.toLowerCase()}:${userId.toLowerCase()}`, SUBSCRIPTION_NAMESPACE);
}

/**
 * Whether the user follows the issue: their row decides; without one, the creator and the assignee
 * do (issues older than subscriptions, so there is no backfill).
 */
export function isSubscribed(
  row: { readonly active: boolean } | undefined,
  issue: { readonly creatorId: string; readonly assigneeId: string | null },
  userId: string,
): boolean {
  return row === undefined ? issue.creatorId === userId || issue.assigneeId === userId : row.active;
}
