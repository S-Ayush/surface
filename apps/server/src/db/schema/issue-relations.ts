/**
 * The `issue_relations` table (SPEC-030 §4.2): the eager `IssueRelation` model. Synced: written
 * only through `sync/repo.ts`. The keys to issues are `ON DELETE RESTRICT`: purge deletes an
 * issue's relations through the repo (one `D` each) before the issue.
 */
import { RELATION_TYPES, type RelationType } from '@surface/domain';
import { sql } from 'drizzle-orm';
import { boolean, check, index, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { issues } from './issues.js';
import { instant, oneOf, syncGroups, teams, users } from './workspace.js';

export const issueRelations = pgTable(
  'issue_relations',
  {
    id: uuid().primaryKey(),
    type: text().$type<RelationType>().notNull(),
    sourceId: uuid()
      .notNull()
      .references(() => issues.id, { onDelete: 'restrict' }),
    targetId: uuid()
      .notNull()
      .references(() => issues.id, { onDelete: 'restrict' }),
    sourceTeamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: 'restrict' }),
    targetTeamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: 'restrict' }),
    sourceOpen: boolean().notNull(),
    creatorId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    syncGroups: syncGroups(),
    createdAt: instant().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('issue_relations_type_source_target_idx').on(t.type, t.sourceId, t.targetId),
    // An issue is the source of at most one duplicate row.
    uniqueIndex('issue_relations_duplicate_source_idx')
      .on(t.sourceId)
      .where(sql`${t.type} = 'duplicate'`),
    index('issue_relations_source_id_idx').on(t.sourceId),
    index('issue_relations_target_id_idx').on(t.targetId),
    index('issue_relations_sync_groups_idx').using('gin', t.syncGroups),
    check('issue_relations_type_check', oneOf(t.type, RELATION_TYPES)),
    check('issue_relations_not_self_check', sql`${t.sourceId} <> ${t.targetId}`),
    check(
      'issue_relations_related_order_check',
      sql`${t.type} <> 'related' OR ${t.sourceId} < ${t.targetId}`,
    ),
  ],
);
