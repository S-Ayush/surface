/**
 * The `Favorite` model (SPEC-021 §4.5, PLAN-021 S6): one thing a user starred, with its place in
 * their order. Synced only in its owner's `user:<id>` group, so it is user-scoped and declares no
 * `groups` and no refs, like `ViewPreference`: the row never resolves its target into anything.
 */
import { defineModel } from './define-model.js';
import { enumOf, str, timestamp, uuid } from './fields.js';
import { VIEW_TABS, type ViewTab } from './view-models.js';

export const FAVORITE_TARGETS = ['issue', 'view', 'teamView', 'team', 'label', 'user'] as const;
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
    /** A fractional key: the user's order. */
    sortOrder: str(),
    createdAt: timestamp(),
    updatedAt: timestamp(),
  },
  indexes: ['userId', 'issueId', 'viewId', 'teamId', 'labelId', 'targetUserId'],
});

/** What names one favorite of a user. */
export type FavoriteKey =
  | { readonly target: 'issue'; readonly issueId: string }
  | { readonly target: 'view'; readonly viewId: string }
  | { readonly target: 'teamView'; readonly teamId: string; readonly tab: ViewTab }
  | { readonly target: 'team'; readonly teamId: string }
  | { readonly target: 'label'; readonly labelId: string }
  | { readonly target: 'user'; readonly targetUserId: string };

/** The columns of the key, all of them: the ones the target doesn't use are null. */
export function favoriteColumns(key: FavoriteKey): {
  readonly target: FavoriteTarget;
  readonly issueId: string | null;
  readonly viewId: string | null;
  readonly teamId: string | null;
  readonly labelId: string | null;
  readonly targetUserId: string | null;
  readonly tab: ViewTab | null;
} {
  return {
    target: key.target,
    issueId: key.target === 'issue' ? key.issueId : null,
    viewId: key.target === 'view' ? key.viewId : null,
    teamId: key.target === 'team' || key.target === 'teamView' ? key.teamId : null,
    labelId: key.target === 'label' ? key.labelId : null,
    targetUserId: key.target === 'user' ? key.targetUserId : null,
    tab: key.target === 'teamView' ? key.tab : null,
  };
}
