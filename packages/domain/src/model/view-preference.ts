/**
 * The `ViewPreference` model (SPEC-021 §4.3, PLAN-021 S5): a user's own display for one view of
 * theirs (a team tab, a custom view, a My issues tab, a label page). Synced only in its owner's
 * `user:<id>` group, so it is user-scoped and declares no `groups` and no refs, like `Draft`: the
 * row says nothing to anyone else, and it never resolves its team, view or label into anything.
 *
 * `display` is a full `ViewState` (SPEC-021 §3.6 item 5). It is stored as given, so reading it back
 * goes through `readViewState`, which degrades field by field (SPEC-021 §3.6 item 4).
 */
import { VIEW_TABS } from './view-models.js';
import { defineModel } from './define-model.js';
import { enumOf, json, str, timestamp, uuid } from './fields.js';

export const VIEW_PREFERENCE_TARGETS = ['team', 'view', 'myIssues', 'label'] as const;
export type ViewPreferenceTarget = (typeof VIEW_PREFERENCE_TARGETS)[number];

/** The tabs of a team's built-in views that keep a personal display (SPEC-021 §4.3). */
export const TEAM_PREFERENCE_TABS = VIEW_TABS;

/** The My issues tabs (SPEC-023 §3.8, AC-32): `viewPreference.set {target: {myIssues: tab}}`. */
export const MY_ISSUES_TABS = ['assigned', 'created'] as const;
export type MyIssuesTab = (typeof MY_ISSUES_TABS)[number];

/** At most this many personal displays per user (SPEC-021 §4.3, D15). */
export const VIEW_PREFERENCE_LIMIT = 500;

export const ViewPreference = defineModel('ViewPreference', {
  load: 'eager',
  fields: {
    /** The owner, set by the server from the actor. */
    userId: uuid(),
    target: enumOf(VIEW_PREFERENCE_TARGETS),
    /** For `team`. */
    teamId: uuid().nullable(),
    /** For `view`. */
    viewId: uuid().nullable(),
    /** For `label` (a label page; a label group's id too). */
    labelId: uuid().nullable(),
    /** For `team` (`all`, `active`, `backlog`) and `myIssues` (`assigned`, `created`). */
    tab: str().nullable(),
    /** A `ViewState`. */
    display: json(),
    createdAt: timestamp(),
    updatedAt: timestamp(),
  },
  indexes: ['userId', 'teamId', 'viewId', 'labelId'],
});

/**
 * What names one preference of a user: the target and the ids or tab it needs. Every other
 * column of the row is null, so `preferenceColumns` is also what a lookup matches on.
 */
export type PreferenceKey =
  | { readonly target: 'team'; readonly teamId: string; readonly tab: string }
  | { readonly target: 'view'; readonly viewId: string }
  | { readonly target: 'myIssues'; readonly tab: string }
  | { readonly target: 'label'; readonly labelId: string };

/** The columns of the key, all of them: the ones the target doesn't use are null. */
export function preferenceColumns(key: PreferenceKey): {
  readonly target: ViewPreferenceTarget;
  readonly teamId: string | null;
  readonly viewId: string | null;
  readonly labelId: string | null;
  readonly tab: string | null;
} {
  return {
    target: key.target,
    teamId: key.target === 'team' ? key.teamId : null,
    viewId: key.target === 'view' ? key.viewId : null,
    labelId: key.target === 'label' ? key.labelId : null,
    tab: key.target === 'team' || key.target === 'myIssues' ? key.tab : null,
  };
}

/** A row the cap looks at: only the two fields that decide who goes. */
export interface PreferenceAge {
  readonly id: string;
  readonly updatedAt: string;
}

const instant = (value: string): number => {
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? 0 : ms;
};

/** Oldest first: by `updatedAt` as a time (a wire value may spell the offset `Z` or `+00:00`), then id. */
function byAge(a: PreferenceAge, b: PreferenceAge): number {
  const byTime = instant(a.updatedAt) - instant(b.updatedAt);
  if (byTime !== 0) return byTime;
  const x = a.id.toLowerCase();
  const y = b.id.toLowerCase();
  return x < y ? -1 : x > y ? 1 : 0;
}

/**
 * The preferences a new one pushes out (SPEC-021 §4.3, AC-31): `others` are the user's other rows
 * (never the one being saved), and the saved one counts as one of `limit`. Returns the oldest,
 * by `updatedAt` then id, so the client's `optimistic` and the server pick the same rows. The row
 * being saved is not in `others`, so it can't go, whatever its time. Saving a row that already
 * exists pushes nothing out: call this only for a new one.
 */
export function preferencesToEvict(
  others: readonly PreferenceAge[],
  limit: number = VIEW_PREFERENCE_LIMIT,
): string[] {
  const excess = others.length + 1 - limit;
  if (excess <= 0) return [];
  return [...others]
    .sort(byAge)
    .slice(0, excess)
    .map((row) => row.id);
}

/**
 * The id the client gives a preference it creates in its overlay, before the server's row (with
 * its own id) arrives. The input of `viewPreference.set` has no `id` (SPEC-021 §6), so the server
 * makes the real one; this one is only a stand-in, the same for the same user and key so that
 * rebuilding the overlay twice gives the same rows (SPEC-003 §8). It is shaped like a UUIDv7 and
 * is never sent.
 */
export function placeholderPreferenceId(userId: string, key: PreferenceKey): string {
  const text = [userId.toLowerCase(), JSON.stringify(preferenceColumns(key))].join('|');
  // Four rounds of FNV-1a with different seeds: 128 bits of a plain string hash, no crypto needed.
  let hex = '';
  for (const seed of [0x811c9dc5, 0x01000193, 0x9e3779b1, 0x85ebca6b]) {
    let h = seed >>> 0;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    hex += h.toString(16).padStart(8, '0');
  }
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
