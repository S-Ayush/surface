/**
 * Favorites (PLAN-021 S6, SPEC-021 §4.5): the eager, user-scoped `Favorite` model. Synced: written
 * only through `sync/repo.ts`, and each row is in its owner's `user:<id>` group only.
 *
 * **No foreign keys, on purpose**, as `view_preferences`: a purged issue's, deleted view's,
 * deleted label's, purged project's, deleted cycle's and purged document's rows are deleted through the repo, and the target guard
 * (`handlers/personal/lock-target.ts`) keeps one from being added while its target is deleted.
 */
import {
  FAVORITE_TARGETS,
  VIEW_TABS,
  type FavoriteTarget,
  type ViewTab,
} from '@surface/domain/model';
import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { instant, oneOf, syncGroups } from './workspace.js';

export const favorites = pgTable(
  'favorites',
  {
    id: uuid().primaryKey(),
    userId: uuid().notNull(),
    target: text().$type<FavoriteTarget>().notNull(),
    issueId: uuid(),
    viewId: uuid(),
    teamId: uuid(),
    labelId: uuid(),
    targetUserId: uuid(),
    tab: text().$type<ViewTab>(),
    projectId: uuid(),
    cycleId: uuid(),
    documentId: uuid(),
    sortOrder: text().notNull(),
    syncGroups: syncGroups(),
    createdAt: instant().notNull().defaultNow(),
    updatedAt: instant().notNull().defaultNow(),
  },
  (t) => [
    check('favorites_target_check', oneOf(t.target, FAVORITE_TARGETS)),
    // Exactly the columns of the target are set.
    check(
      'favorites_key_check',
      sql`num_nonnulls(${t.issueId}, ${t.viewId}, ${t.teamId}, ${t.labelId}, ${t.targetUserId}, ${t.projectId}, ${t.cycleId}, ${t.documentId}) = 1
        AND CASE ${t.target}
          WHEN 'issue' THEN ${t.issueId} IS NOT NULL AND ${t.tab} IS NULL
          WHEN 'view' THEN ${t.viewId} IS NOT NULL AND ${t.tab} IS NULL
          WHEN 'teamView' THEN ${t.teamId} IS NOT NULL AND ${t.tab} IS NOT NULL AND ${oneOf(t.tab, VIEW_TABS)}
          WHEN 'team' THEN ${t.teamId} IS NOT NULL AND ${t.tab} IS NULL
          WHEN 'label' THEN ${t.labelId} IS NOT NULL AND ${t.tab} IS NULL
          WHEN 'user' THEN ${t.targetUserId} IS NOT NULL AND ${t.tab} IS NULL
          WHEN 'project' THEN ${t.projectId} IS NOT NULL AND ${t.tab} IS NULL
          WHEN 'cycle' THEN ${t.cycleId} IS NOT NULL AND ${t.tab} IS NULL
          ELSE ${t.documentId} IS NOT NULL AND ${t.tab} IS NULL
        END`,
    ),
    uniqueIndex('favorites_user_issue_idx')
      .on(t.userId, t.issueId)
      .where(sql`${t.target} = 'issue'`),
    uniqueIndex('favorites_user_view_idx')
      .on(t.userId, t.viewId)
      .where(sql`${t.target} = 'view'`),
    uniqueIndex('favorites_user_team_view_idx')
      .on(t.userId, t.teamId, t.tab)
      .where(sql`${t.target} = 'teamView'`),
    uniqueIndex('favorites_user_team_idx')
      .on(t.userId, t.teamId)
      .where(sql`${t.target} = 'team'`),
    uniqueIndex('favorites_user_label_idx')
      .on(t.userId, t.labelId)
      .where(sql`${t.target} = 'label'`),
    uniqueIndex('favorites_user_user_idx')
      .on(t.userId, t.targetUserId)
      .where(sql`${t.target} = 'user'`),
    uniqueIndex('favorites_user_project_idx')
      .on(t.userId, t.projectId)
      .where(sql`${t.target} = 'project'`),
    uniqueIndex('favorites_user_cycle_idx')
      .on(t.userId, t.cycleId)
      .where(sql`${t.target} = 'cycle'`),
    uniqueIndex('favorites_user_document_idx')
      .on(t.userId, t.documentId)
      .where(sql`${t.target} = 'document'`),
    // The clean-ups find every user's rows of a deleted target by these.
    index('favorites_issue_id_idx')
      .on(t.issueId)
      .where(sql`${t.issueId} IS NOT NULL`),
    index('favorites_view_id_idx')
      .on(t.viewId)
      .where(sql`${t.viewId} IS NOT NULL`),
    index('favorites_label_id_idx')
      .on(t.labelId)
      .where(sql`${t.labelId} IS NOT NULL`),
    index('favorites_project_id_idx')
      .on(t.projectId)
      .where(sql`${t.projectId} IS NOT NULL`),
    index('favorites_cycle_id_idx')
      .on(t.cycleId)
      .where(sql`${t.cycleId} IS NOT NULL`),
    index('favorites_document_id_idx')
      .on(t.documentId)
      .where(sql`${t.documentId} IS NOT NULL`),
    index('favorites_user_order_idx').on(t.userId, t.sortOrder, t.id),
    index('favorites_sync_groups_idx').using('gin', t.syncGroups),
  ],
);
