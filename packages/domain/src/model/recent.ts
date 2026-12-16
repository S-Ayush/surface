/**
 * The `Recent` model (SPEC-023 §4.5, PLAN-023 S10): something a user opened or ran, with when.
 * Synced only in its owner's `user:<id>` group, so it is user-scoped and declares no `groups` and
 * no refs, like `Favorite`: the row never resolves its target into anything, and holds no text.
 */
import { defineModel } from './define-model.js';
import { enumOf, str, timestamp, uuid } from './fields.js';

export const RECENT_TARGETS = ['issue', 'user', 'command'] as const;
export type RecentTarget = (typeof RECENT_TARGETS)[number];

/** Issues and people together. */
export const RECENT_ITEM_LIMIT = 50;
export const RECENT_COMMAND_LIMIT = 20;
export const RECENT_COMMAND_ID_PATTERN = /^[a-z][a-z0-9-]*(:[A-Za-z0-9.-]+)*$/;
export const RECENT_COMMAND_ID_MAX = 200;

export const Recent = defineModel('Recent', {
  load: 'eager',
  fields: {
    /** The owner, set by the server from the actor. */
    userId: uuid(),
    target: enumOf(RECENT_TARGETS),
    issueId: uuid().nullable(),
    /** The opened profile's user; `userId` is the owner. */
    targetUserId: uuid().nullable(),
    commandId: str().nullable(),
    openedAt: timestamp(),
    createdAt: timestamp(),
    updatedAt: timestamp(),
  },
  indexes: ['userId', 'issueId', 'targetUserId', 'commandId'],
});

/** What names one recent of a user. */
export type RecentKey =
  | { readonly target: 'issue'; readonly issueId: string }
  | { readonly target: 'user'; readonly targetUserId: string }
  | { readonly target: 'command'; readonly commandId: string };

/** The columns of the key, all of them: the ones the target doesn't use are null. */
export function recentColumns(key: RecentKey): {
  readonly target: RecentTarget;
  readonly issueId: string | null;
  readonly targetUserId: string | null;
  readonly commandId: string | null;
} {
  return {
    target: key.target,
    issueId: key.target === 'issue' ? key.issueId : null,
    targetUserId: key.target === 'user' ? key.targetUserId : null,
    commandId: key.target === 'command' ? key.commandId : null,
  };
}

/** A recent as far as its place under the cap goes. */
export interface RecentPlace {
  readonly id: string;
  readonly target: string;
  readonly openedAt: string | Date;
}

/**
 * The ids to delete so that `rows`, all of one owner's and the row just recorded among them, fit
 * the cap of `target`'s kind: the oldest first, never `keepId`. One function for the server and
 * the client's `optimistic`.
 */
export function recentOverflow(
  rows: readonly RecentPlace[],
  target: RecentTarget,
  keepId: string,
): string[] {
  const command = target === 'command';
  const limit = command ? RECENT_COMMAND_LIMIT : RECENT_ITEM_LIMIT;
  const at = (row: RecentPlace) => new Date(row.openedAt).getTime();
  const kind = rows.filter((row) => (row.target === 'command') === command);
  const excess = kind.length - limit;
  if (excess <= 0) return [];
  return kind
    .filter((row) => row.id !== keepId)
    .sort((a, b) => at(a) - at(b) || (a.id < b.id ? -1 : 1))
    .slice(0, excess)
    .map((row) => row.id);
}
