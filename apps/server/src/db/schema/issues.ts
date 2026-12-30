/**
 * Issue tables (PLAN-011 S3, SPEC-011 §4.10, domain-model §4.6).
 *
 * Synced (written only through `sync/repo.ts`): `issues` (eager, the `Issue` model) and the
 * content tables `issue_content` and `issue_history`, whose models PLAN-011 S5a registers. Like
 * every synced table, each holds only its model's fields plus `sync_groups` and `archived_at`.
 * Server-only: `issue_search_text`, the plain text of a description for search (SPEC-011 §4.3).
 *
 * Every foreign key from an issue table is `ON DELETE RESTRICT` (the default `NO ACTION` defers
 * nothing here, but RESTRICT says it), except `issue_history.api_key_id`, which names no action
 * (SPEC-060 §4.1; key rows are never deleted): a status can't vanish under an issue, and purge deletes an
 * issue's content and history explicitly before the issue (SPEC-015 §4.5, ADR-0022), so no
 * cascade hides that choice. `labelIds` has no foreign key (Postgres has no array keys): the
 * handlers check them and `label.delete` keeps them clean (SPEC-011 §4.9).
 *
 * Drizzle can't declare a column collation, so one line of this slice's migration (`0013`) is
 * hand-written: `issues.sort_order` is `COLLATE "C"` (byte order, the order of the fractional
 * keys, like `workflow_statuses.position` in `0010`). Later `db:generate` runs leave it alone.
 */
import {
  HISTORY_ACTOR_KINDS,
  ISSUE_HISTORY_KINDS,
  type HistoryActorKind,
  type IssueHistoryKind,
} from '@surface/domain';
import { sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { apiKeys } from './api-keys.js';
import { cycles } from './cycles.js';
import { projectMilestones, projects } from './projects.js';
import { DESCRIPTION_TSVECTOR_SQL, TITLE_TSVECTOR_SQL } from '../search-sql.js';
import { tsvector } from './tsvector.js';
import { instant, oneOf, syncGroups, teams, users, workflowStatuses } from './workspace.js';

const audit = () => ({
  createdAt: instant().notNull().defaultNow(),
  updatedAt: instant().notNull().defaultNow(),
});

export const issues = pgTable(
  'issues',
  {
    id: uuid().primaryKey(),
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: 'restrict' }),
    /**
     * Per team, gap-free in commit order (§4.5, INV-08). Nullable only because the model is: the
     * client's overlay holds a pending issue without one. The server always sets it (CHECK).
     */
    number: integer(),
    title: text().notNull(),
    /** A status of `team_id` (INV-06): the composite key below enforces it. */
    statusId: uuid().notNull(),
    priority: integer().notNull().default(0),
    assigneeId: uuid().references(() => users.id, { onDelete: 'restrict' }),
    labelIds: uuid()
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    estimate: integer(),
    /** A calendar date (`YYYY-MM-DD`), no time zone. */
    dueDate: date({ mode: 'string' }),
    /** Fractional key with jitter (`order-key.ts`). `COLLATE "C"` is set by hand in `0013`. */
    sortOrder: text().notNull(),
    creatorId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    startedAt: instant(),
    completedAt: instant(),
    canceledAt: instant(),
    // SPEC-042 §4.1 (PLAN-042 S1; its migration is pending).
    triagedAt: instant(),
    snoozedUntil: instant(),
    archivedAt: instant(),
    deletedAt: instant(),
    deletedById: uuid().references(() => users.id, { onDelete: 'restrict' }),
    // M3. The `SET NULL` keys are the specs'; `issues` is synced, so the code that deletes a
    // parent, cycle, project or milestone clears these with logged updates first (rule 2).
    parentId: uuid().references((): AnyPgColumn => issues.id, { onDelete: 'set null' }),
    /** Fractional key, set iff `parent_id` is. `COLLATE "C"` is set by hand in the migration. */
    subIssueSortOrder: text(),
    /** Server-maintained: the ancestor whose delete deleted this row (SPEC-030 §4.1). */
    deletedWithId: uuid().references((): AnyPgColumn => issues.id, { onDelete: 'set null' }),
    cycleId: uuid().references(() => cycles.id, { onDelete: 'set null' }),
    projectId: uuid().references(() => projects.id, { onDelete: 'set null' }),
    projectMilestoneId: uuid().references(() => projectMilestones.id, { onDelete: 'set null' }),
    syncGroups: syncGroups(),
    ...audit(),
  },
  (t) => [
    foreignKey({
      name: 'issues_status_team_fk',
      columns: [t.statusId, t.teamId],
      // `workflow_statuses_id_team_key` (also the target of the teams' default status).
      foreignColumns: [workflowStatuses.id, workflowStatuses.teamId],
    }).onDelete('restrict'),
    // INV-08: a committed number is never reused in its team.
    uniqueIndex('issues_team_number_idx').on(t.teamId, t.number),
    // Manual order (§4.5): reads order by `(sort_order, id)` in byte order.
    index('issues_sort_order_idx').on(sql`${t.sortOrder} COLLATE "C"`, t.id),
    // The status key's RESTRICT check, and SPEC-010's "is any issue on this status?".
    index('issues_status_id_idx').on(t.statusId),
    // Beyond §4.10: `firstSortKey` reads a team's lowest key under the team's counter lock, so
    // it must not scan the team's issues (PLAN-011 S3 review).
    index('issues_team_sort_order_idx').on(t.teamId, sql`${t.sortOrder} COLLATE "C"`),
    index('issues_label_ids_idx').using('gin', t.labelIds),
    index('issues_parent_id_idx')
      .on(t.parentId)
      .where(sql`${t.parentId} IS NOT NULL`),
    index('issues_deleted_with_id_idx')
      .on(t.deletedWithId)
      .where(sql`${t.deletedWithId} IS NOT NULL`),
    // The roll's batches and a cycle's page read by cycle.
    index('issues_cycle_id_idx')
      .on(t.cycleId)
      .where(sql`${t.cycleId} IS NOT NULL`),
    index('issues_project_id_idx')
      .on(t.projectId)
      .where(sql`${t.projectId} IS NOT NULL`),
    index('issues_project_milestone_id_idx')
      .on(t.projectMilestoneId)
      .where(sql`${t.projectMilestoneId} IS NOT NULL`),
    // SPEC-015 §4.9: the purge job and the Recently deleted tab read only deleted issues.
    index('issues_deleted_at_idx')
      .on(t.deletedAt)
      .where(sql`${t.deletedAt} IS NOT NULL`),
    // `contains` filters on the title (PLAN-003 S5): case-insensitive in the ICU collation.
    index('issues_title_trgm_idx').using(
      'gin',
      sql`lower(${t.title} COLLATE "und-x-icu") gin_trgm_ops`,
    ),
    // Title full-text search (SPEC-023 §4.2, D34): an expression index, so the synced table gains
    // no column. A query uses it only with the same expression (`TITLE_TSVECTOR_SQL`).
    index('issues_title_tsv_idx').using('gin', sql.raw(TITLE_TSVECTOR_SQL)),
    index('issues_sync_groups_idx').using('gin', t.syncGroups),
    check('issues_number_check', sql`${t.number} IS NOT NULL AND ${t.number} >= 1`),
    check('issues_title_check', sql`char_length(${t.title}) BETWEEN 1 AND 255`),
    check('issues_priority_check', sql`${t.priority} BETWEEN 0 AND 4`),
    check('issues_label_ids_check', sql`cardinality(${t.labelIds}) <= 20`),
    check('issues_deleted_by_check', sql`${t.deletedById} IS NULL OR ${t.deletedAt} IS NOT NULL`),
  ],
);

/** One row per issue, `id` = the issue's id (SPEC-011 §4.3). A content model from PLAN-011 S5a. */
export const issueContent = pgTable(
  'issue_content',
  {
    id: uuid().primaryKey(),
    issueId: uuid()
      .notNull()
      .references(() => issues.id, { onDelete: 'restrict' }),
    /** Denormalised: always the issue's team (§5.1, D4). The repo sets it from the issue row. */
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: 'restrict' }),
    /** Editor JSON (SPEC-013); `EMPTY_DOC` when empty, never null. */
    description: jsonb().notNull(),
    version: integer().notNull().default(1),
    syncGroups: syncGroups(),
    ...audit(),
  },
  (t) => [
    index('issue_content_issue_id_idx').on(t.issueId),
    index('issue_content_sync_groups_idx').using('gin', t.syncGroups),
    check('issue_content_id_check', sql`${t.id} = ${t.issueId}`),
    check('issue_content_version_check', sql`${t.version} >= 1`),
  ],
);

/** An issue's activity (SPEC-011 §4.4). A content model from PLAN-011 S5a. */
export const issueHistory = pgTable(
  'issue_history',
  {
    id: uuid().primaryKey(),
    issueId: uuid()
      .notNull()
      .references(() => issues.id, { onDelete: 'restrict' }),
    /** Denormalised: always the issue's team (§5.1, D4). The repo sets it from the issue row. */
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: 'restrict' }),
    actorKind: text().$type<HistoryActorKind>().notNull(),
    /** Null for `system`; the key's owner for `api` and `mcp`. */
    actorId: uuid().references(() => users.id, { onDelete: 'restrict' }),
    /**
     * For `api` and `mcp`. The foreign key has no `ON DELETE` action: key rows are never
     * deleted (SPEC-060 §4.1). A synced table pointing at a server-only one.
     */
    apiKeyId: uuid().references(() => apiKeys.id),
    kind: text().$type<IssueHistoryKind>().notNull(),
    /** Field → `{ from, to }`, with names stored next to ids (§4.4). */
    changes: jsonb().notNull().default({}),
    syncGroups: syncGroups(),
    ...audit(),
  },
  (t) => [
    index('issue_history_issue_id_created_at_idx').on(t.issueId, t.createdAt),
    index('issue_history_sync_groups_idx').using('gin', t.syncGroups),
    check('issue_history_actor_kind_check', oneOf(t.actorKind, HISTORY_ACTOR_KINDS)),
    check('issue_history_kind_check', oneOf(t.kind, ISSUE_HISTORY_KINDS)),
    check('issue_history_actor_check', sql`(${t.actorKind} = 'system') = (${t.actorId} IS NULL)`),
    check(
      'issue_history_api_key_check',
      sql`${t.apiKeyId} IS NULL OR ${t.actorKind} IN ('api', 'mcp')`,
    ),
  ],
);

/**
 * The plain text of an issue's description, for search (SPEC-011 §4.3). Server-only: written by
 * the server in the content's transaction, never synced, never computed optimistically. Purge
 * removes it with the issue.
 */
export const issueSearchText = pgTable(
  'issue_search_text',
  {
    issueId: uuid()
      .primaryKey()
      .references(() => issues.id, { onDelete: 'cascade' }),
    descriptionText: text().notNull(),
    /** Generated by Postgres (SPEC-023 §4.2, D34); no handler writes it. */
    searchVector: tsvector().notNull().generatedAlwaysAs(sql.raw(DESCRIPTION_TSVECTOR_SQL)),
  },
  (t) => [index('issue_search_text_search_vector_idx').using('gin', t.searchVector)],
);

/**
 * Identifiers an issue had before it moved to another team (SPEC-031 §4, ADR-0036). Server-only:
 * never synced, because `SEC-12` alone reveals a private team's key. An alias resolves only for
 * an actor who can see both the issue and `from_team_id`. Deleted with the issue at purge.
 */
export const issueIdentifierAliases = pgTable(
  'issue_identifier_aliases',
  {
    identifier: text().primaryKey(),
    issueId: uuid()
      .notNull()
      .references(() => issues.id, { onDelete: 'cascade' }),
    fromTeamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: 'restrict' }),
  },
  (t) => [index('issue_identifier_aliases_issue_id_idx').on(t.issueId)],
);
