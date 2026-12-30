/**
 * The `Favorite` model (SPEC-021 §4.5, PLAN-021 S6): one thing a user starred, with its place in
 * their order. Synced only in its owner's `user:<id>` group, so it is user-scoped and declares no
 * `groups` and no refs, like `ViewPreference`: the row never resolves its target into anything.
 */
import { keyBetween } from '../order-key.js';
import { defineModel } from './define-model.js';
import { enumOf, str, timestamp, uuid } from './fields.js';
import { VIEW_TABS, type ViewTab } from './view-models.js';

export const FAVORITE_TARGETS = [
  'issue',
  'view',
  'teamView',
  'team',
  'label',
  'user',
  // M3 (SPEC-034 §4): a project and a cycle, each deleted through a logged delete.
  'project',
  'cycle',
  // SPEC-043 §6.
  'document',
] as const;
export type FavoriteTarget = (typeof FAVORITE_TARGETS)[number];

/** SPEC-021 §3.7 item 8. */
export const FAVORITE_LIMIT = 100;
export const FAVORITE_LIMIT_MESSAGE = 'You have 100 favorites. Remove one to add another.';

export const Favorite = defineModel('Favorite', {
  load: 'eager',
  fields: {
    /** The owner, set by the server from the actor. */
    userId: uuid(),
    target: enumOf(FAVORITE_TARGETS),
    issueId: uuid().nullable(),
    viewId: uuid().nullable(),
    /** For `team` and `teamView`. */
    teamId: uuid().nullable(),
    /** A label or a label group. */
    labelId: uuid().nullable(),
    /** The favorited user; `userId` is the owner. */
    targetUserId: uuid().nullable(),
    /** For `teamView` only. */
    tab: enumOf(VIEW_TABS).nullable(),
    projectId: uuid().nullable(),
    cycleId: uuid().nullable(),
    documentId: uuid().nullable(),
    /** A fractional key: the user's order. */
    sortOrder: str(),
    createdAt: timestamp(),
    updatedAt: timestamp(),
  },
  indexes: [
    'userId',
    'issueId',
    'viewId',
    'teamId',
    'labelId',
    'targetUserId',
    'projectId',
    'cycleId',
    'documentId',
  ],
});

/** What names one favorite of a user. */
export type FavoriteKey =
  | { readonly target: 'issue'; readonly issueId: string }
  | { readonly target: 'view'; readonly viewId: string }
  | { readonly target: 'teamView'; readonly teamId: string; readonly tab: ViewTab }
  | { readonly target: 'team'; readonly teamId: string }
  | { readonly target: 'label'; readonly labelId: string }
  | { readonly target: 'user'; readonly targetUserId: string }
  | { readonly target: 'project'; readonly projectId: string }
  | { readonly target: 'cycle'; readonly cycleId: string }
  | { readonly target: 'document'; readonly documentId: string };

/** The columns of the key, all of them: the ones the target doesn't use are null. */
export function favoriteColumns(key: FavoriteKey): {
  readonly target: FavoriteTarget;
  readonly issueId: string | null;
  readonly viewId: string | null;
  readonly teamId: string | null;
  readonly labelId: string | null;
  readonly targetUserId: string | null;
  readonly tab: ViewTab | null;
  readonly projectId: string | null;
  readonly cycleId: string | null;
  readonly documentId: string | null;
} {
  return {
    target: key.target,
    issueId: key.target === 'issue' ? key.issueId : null,
    viewId: key.target === 'view' ? key.viewId : null,
    teamId: key.target === 'team' || key.target === 'teamView' ? key.teamId : null,
    labelId: key.target === 'label' ? key.labelId : null,
    targetUserId: key.target === 'user' ? key.targetUserId : null,
    tab: key.target === 'teamView' ? key.tab : null,
    projectId: key.target === 'project' ? key.projectId : null,
    cycleId: key.target === 'cycle' ? key.cycleId : null,
    documentId: key.target === 'document' ? key.documentId : null,
  };
}

/** A favorite as far as its place in the list goes. */
export interface FavoritePlace {
  readonly id: string;
  readonly sortOrder: string;
}

const byPlace = (a: FavoritePlace, b: FavoritePlace): number =>
  a.sortOrder < b.sortOrder ? -1 : a.sortOrder > b.sortOrder ? 1 : a.id < b.id ? -1 : 1;

/**
 * The key that puts a favorite just after `after`, else just before `before`, else at the end
 * (SPEC-021 §6). `rows` are all of the owner's favorites and `movedId` the one being moved
 * (undefined for a new one). One function for the server and the client's `optimistic`. A
 * neighbour that is not among the rows counts as not given. Throws when the two neighbours share
 * a key, as `keyBetween` does.
 */
export function favoriteKeyBetween(
  rows: readonly FavoritePlace[],
  movedId: string | undefined,
  to: { readonly after?: string | null | undefined; readonly before?: string | null | undefined },
  jitter: string,
): string {
  const others = rows.filter((row) => row.id !== movedId).sort(byPlace);
  const find = (id: string | null | undefined) =>
    id === null || id === undefined
      ? -1
      : others.findIndex((row) => row.id.toLowerCase() === id.toLowerCase());
  const after = find(to.after);
  const before = find(to.before);
  const index = after >= 0 ? after + 1 : before >= 0 ? before : others.length;
  return keyBetween(others[index - 1]?.sortOrder ?? null, others[index]?.sortOrder ?? null, jitter);
}
