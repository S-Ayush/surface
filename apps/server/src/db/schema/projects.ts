/**
 * Project tables (SPEC-033 §4): the eager `Project`, `ProjectTeam`, `ProjectMember` and
 * `ProjectMilestone` models and the content model `ProjectContent`. Synced: written only through
 * `sync/repo.ts`.
 *
 * Every foreign key from these tables is `ON DELETE RESTRICT`: purge deletes a project's rows
 * through the repo, one logged `D` each, before the project. The issues' own keys to a project
 * and a milestone are `SET NULL` (`issues.ts`), but purge clears them with logged updates first.
 *
 * `project_milestones.sort_order` is `COLLATE "C"`, set by hand in the migration.
 */
import { COLOR_HUES, PROJECT_STATUSES, type ColorHue, type ProjectStatus } from '@surface/domain';
import { sql } from 'drizzle-orm';
import {
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { instant, oneOf, syncGroups, teams, users } from './workspace.js';

const audit = () => ({
  createdAt: instant().notNull().defaultNow(),
  updatedAt: instant().notNull().defaultNow(),
});

export const projects = pgTable(
  'projects',
  {
    id: uuid().primaryKey(),
    name: text().notNull(),
    icon: text(),
    color: text().$type<ColorHue>().notNull().default('gray'),
    summary: text().notNull().default(''),
    status: text().$type<ProjectStatus>().notNull().default('backlog'),
    priority: integer().notNull().default(0),
    leadId: uuid().references(() => users.id, { onDelete: 'restrict' }),
    leadTeamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: 'restrict' }),
    startDate: date({ mode: 'string' }),
    targetDate: date({ mode: 'string' }),
    completedAt: instant(),
    canceledAt: instant(),
    archivedAt: instant(),
    deletedAt: instant(),
    deletedById: uuid().references(() => users.id, { onDelete: 'restrict' }),
    creatorId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    syncGroups: syncGroups(),
    ...audit(),
  },
  (t) => [
    index('projects_lead_team_id_idx').on(t.leadTeamId),
    // The purge step and Recently deleted read only deleted projects.
    index('projects_deleted_at_idx')
      .on(t.deletedAt)
      .where(sql`${t.deletedAt} IS NOT NULL`),
    index('projects_sync_groups_idx').using('gin', t.syncGroups),
    check('projects_name_check', sql`char_length(${t.name}) BETWEEN 1 AND 120`),
    check('projects_summary_check', sql`char_length(${t.summary}) <= 255`),
    check('projects_status_check', oneOf(t.status, PROJECT_STATUSES)),
    check('projects_color_check', oneOf(t.color, COLOR_HUES)),
    check('projects_priority_check', sql`${t.priority} BETWEEN 0 AND 4`),
    check(
      'projects_dates_check',
      sql`${t.startDate} IS NULL OR ${t.targetDate} IS NULL OR ${t.startDate} <= ${t.targetDate}`,
    ),
    check('projects_deleted_by_check', sql`${t.deletedById} IS NULL OR ${t.deletedAt} IS NOT NULL`),
  ],
);

export const projectTeams = pgTable(
  'project_teams',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'restrict' }),
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: 'restrict' }),
    syncGroups: syncGroups(),
    ...audit(),
  },
  (t) => [
    unique('project_teams_project_team_key').on(t.projectId, t.teamId),
    index('project_teams_team_id_idx').on(t.teamId),
    index('project_teams_sync_groups_idx').using('gin', t.syncGroups),
  ],
);

export const projectMembers = pgTable(
  'project_members',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'restrict' }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    syncGroups: syncGroups(),
    ...audit(),
  },
  (t) => [
    unique('project_members_project_user_key').on(t.projectId, t.userId),
    index('project_members_user_id_idx').on(t.userId),
    index('project_members_sync_groups_idx').using('gin', t.syncGroups),
  ],
);

export const projectMilestones = pgTable(
  'project_milestones',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'restrict' }),
    name: text().notNull(),
    description: text().notNull().default(''),
    targetDate: date({ mode: 'string' }),
    /** Fractional key. `COLLATE "C"` is set by hand in the migration. */
    sortOrder: text().notNull(),
    syncGroups: syncGroups(),
    ...audit(),
  },
  (t) => [
    index('project_milestones_project_id_idx').on(t.projectId),
    index('project_milestones_sync_groups_idx').using('gin', t.syncGroups),
    check('project_milestones_name_check', sql`char_length(${t.name}) BETWEEN 1 AND 120`),
    check('project_milestones_description_check', sql`char_length(${t.description}) <= 2000`),
  ],
);

/** One row per project, `id` = the project's id (as `issue_content`). */
export const projectContent = pgTable(
  'project_content',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'restrict' }),
    overview: jsonb().notNull(),
    version: integer().notNull().default(1),
    syncGroups: syncGroups(),
    ...audit(),
  },
  (t) => [
    index('project_content_project_id_idx').on(t.projectId),
    index('project_content_sync_groups_idx').using('gin', t.syncGroups),
    check('project_content_id_check', sql`${t.id} = ${t.projectId}`),
    check('project_content_version_check', sql`${t.version} >= 1`),
  ],
);
