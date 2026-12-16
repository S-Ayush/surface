/**
 * View preferences (PLAN-021 S5, SPEC-021 §4.3): the eager, user-scoped `ViewPreference` model.
 * Synced: written only through `sync/repo.ts`, and each row is in its owner's `user:<id>` group
 * only, whatever its target (the groups come from `userId` alone, `sync/models.ts`).
 *
 * **No foreign keys, on purpose** (PLAN-021 S5): a row names a team, a view or a label, and a
 * delete of any of them must not wait for, or be blocked by, every user's preference. A deleted
 * view's or label's rows are deleted through the repo (`view.delete`, `label.delete`, one `D` each
 * to their owner), and the target guard (`handlers/personal/lock-target.ts`) keeps one from being
 * added to a target while it is deleted. `user_id` has none either: the handler takes the owner's
 * `users` row `FOR NO KEY UPDATE` itself, and the owner is the actor, who exists.
 *
 * One row per user and target: one CHECK says which columns a target sets, and one partial unique
 * index per target (the same idea as `drafts`). The cap of 500 rows per user is the handler's:
 * it deletes the oldest, under the owner's lock, in the same transaction.
 */
import {
  MY_ISSUES_TABS,
  TEAM_PREFERENCE_TABS,
  VIEW_PREFERENCE_TARGETS,
  type ViewPreferenceTarget,
} from '@surface/domain/model';
import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { instant, oneOf, syncGroups } from './workspace.js';

export const viewPreferences = pgTable(
  'view_preferences',
  {
    id: uuid().primaryKey(),
    userId: uuid().notNull(),
    target: text().$type<ViewPreferenceTarget>().notNull(),
    teamId: uuid(),
    viewId: uuid(),
    labelId: uuid(),
    tab: text(),
    display: jsonb().notNull(),
    syncGroups: syncGroups(),
    createdAt: instant().notNull().defaultNow(),
    updatedAt: instant().notNull().defaultNow(),
  },
  (t) => [
    check('view_preferences_target_check', oneOf(t.target, VIEW_PREFERENCE_TARGETS)),
    // Exactly the columns of the target are set, and a tab is one the target names.
    check(
      'view_preferences_key_check',
      // `tab IS NOT NULL` is needed: `NULL IN (…)` is null, and a CHECK accepts null.
      sql`(${t.target} = 'team' AND ${t.teamId} IS NOT NULL AND ${t.tab} IS NOT NULL
          AND ${oneOf(t.tab, TEAM_PREFERENCE_TABS)}
          AND ${t.viewId} IS NULL AND ${t.labelId} IS NULL)
        OR (${t.target} = 'view' AND ${t.viewId} IS NOT NULL AND ${t.teamId} IS NULL
          AND ${t.labelId} IS NULL AND ${t.tab} IS NULL)
        OR (${t.target} = 'myIssues' AND ${t.tab} IS NOT NULL AND ${oneOf(t.tab, MY_ISSUES_TABS)}
          AND ${t.teamId} IS NULL
          AND ${t.viewId} IS NULL AND ${t.labelId} IS NULL)
        OR (${t.target} = 'label' AND ${t.labelId} IS NOT NULL AND ${t.teamId} IS NULL
          AND ${t.viewId} IS NULL AND ${t.tab} IS NULL)`,
    ),
    uniqueIndex('view_preferences_user_team_tab_idx')
      .on(t.userId, t.teamId, t.tab)
      .where(sql`${t.target} = 'team'`),
    uniqueIndex('view_preferences_user_view_idx')
      .on(t.userId, t.viewId)
      .where(sql`${t.target} = 'view'`),
    uniqueIndex('view_preferences_user_my_issues_idx')
      .on(t.userId, t.tab)
      .where(sql`${t.target} = 'myIssues'`),
    uniqueIndex('view_preferences_user_label_idx')
      .on(t.userId, t.labelId)
      .where(sql`${t.target} = 'label'`),
    // The cascades find a deleted view's or label's rows of every user by these.
    index('view_preferences_view_id_idx')
      .on(t.viewId)
      .where(sql`${t.viewId} IS NOT NULL`),
    index('view_preferences_label_id_idx')
      .on(t.labelId)
      .where(sql`${t.labelId} IS NOT NULL`),
    // The cap finds a user's oldest rows.
    index('view_preferences_user_updated_idx').on(t.userId, t.updatedAt, t.id),
    index('view_preferences_sync_groups_idx').using('gin', t.syncGroups),
  ],
);
