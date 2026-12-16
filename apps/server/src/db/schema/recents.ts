/**
 * Recents (PLAN-023 S10, SPEC-023 §4.5): the eager, user-scoped `Recent` model. Synced: written only
 * through `sync/repo.ts`, and each row is in its owner's `user:<id>` group only.
 *
 * No foreign key to the issue or the opened user, as `favorites`: a purged issue's rows are deleted
 * through the repo, and the target guard keeps one from being added while the issue is purged.
 */
import { RECENT_TARGETS, type RecentTarget } from '@surface/domain/model';
import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { instant, oneOf, syncGroups, users } from './workspace.js';

export const recents = pgTable(
  'recents',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    target: text().$type<RecentTarget>().notNull(),
    issueId: uuid(),
    targetUserId: uuid(),
    commandId: text(),
    openedAt: instant().notNull(),
    syncGroups: syncGroups(),
    createdAt: instant().notNull().defaultNow(),
    updatedAt: instant().notNull().defaultNow(),
  },
  (t) => [
    check('recents_target_check', oneOf(t.target, RECENT_TARGETS)),
    check(
      'recents_key_check',
      sql`num_nonnulls(${t.issueId}, ${t.targetUserId}, ${t.commandId}) = 1
        AND CASE ${t.target}
          WHEN 'issue' THEN ${t.issueId} IS NOT NULL
          WHEN 'user' THEN ${t.targetUserId} IS NOT NULL
          ELSE ${t.commandId} IS NOT NULL
        END`,
    ),
    uniqueIndex('recents_user_issue_idx')
      .on(t.userId, t.issueId)
      .where(sql`${t.target} = 'issue'`),
    uniqueIndex('recents_user_user_idx')
      .on(t.userId, t.targetUserId)
      .where(sql`${t.target} = 'user'`),
    uniqueIndex('recents_user_command_idx')
      .on(t.userId, t.commandId)
      .where(sql`${t.target} = 'command'`),
    index('recents_issue_id_idx')
      .on(t.issueId)
      .where(sql`${t.issueId} IS NOT NULL`),
    index('recents_user_opened_idx').on(t.userId, t.openedAt),
    index('recents_sync_groups_idx').using('gin', t.syncGroups),
  ],
);
