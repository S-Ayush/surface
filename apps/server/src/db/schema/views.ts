/**
 * Custom views and view defaults (PLAN-021 S4, SPEC-021 §4.1, §4.2, §5.1): the eager `CustomView`
 * and `ViewDefault` models. Synced: written only through `sync/repo.ts`, and the table holds only
 * its model's fields plus `sync_groups`.
 *
 * Sync groups (permissions.md §2): a workspace view is in `workspace`, a team view and a team's
 * default in the team's groups (`workspace` while it is public, `team:<id>` once private), a
 * personal view in `user:<ownerId>` only.
 *
 * Every foreign key is `ON DELETE RESTRICT`: no team or user is deleted in M2, and a later
 * delete must remove a team's views through the repo (one `D` each), never by a cascade the
 * sync log can't see. `ViewPreference` and `Favorite` (S5, S6) have no foreign keys by design.
 */
import {
  VIEW_MODELS,
  VIEW_SCOPES,
  VIEW_TABS,
  type ViewModel,
  type ViewScopeKind,
  type ViewTab,
} from '@surface/domain/model';
import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { instant, oneOf, syncGroups, teams, users } from './workspace.js';

export const customViews = pgTable(
  'custom_views',
  {
    id: uuid().primaryKey(),
    /**
     * The CHECK below already allows `project` (SPEC-034), so M3's project views need no
     * migration; `VIEW_MODELS`, what the model and the operations accept, is still `issue` only.
     */
    model: text().$type<ViewModel>().notNull(),
    name: text().notNull(),
    description: text().notNull().default(''),
    icon: text(),
    color: text(),
    scope: text().$type<ViewScopeKind>().notNull(),
    /** Set exactly when `scope = 'team'` (CHECK below). */
    teamId: uuid().references(() => teams.id, { onDelete: 'restrict' }),
    ownerId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    creatorId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    filters: jsonb().notNull(),
    display: jsonb().notNull(),
    syncGroups: syncGroups(),
    createdAt: instant().notNull().defaultNow(),
    updatedAt: instant().notNull().defaultNow(),
  },
  (t) => [
    check('custom_views_model_check', oneOf(t.model, [...VIEW_MODELS, 'project'])),
    check('custom_views_scope_check', oneOf(t.scope, VIEW_SCOPES)),
    // `scope` is NOT NULL, so both sides are plain booleans: a team view with no team, and any
    // other view with one, are both refused.
    check('custom_views_team_check', sql`(${t.scope} = 'team') = (${t.teamId} IS NOT NULL)`),
    index('custom_views_team_id_idx').on(t.teamId),
    index('custom_views_sync_groups_idx').using('gin', t.syncGroups),
  ],
);

export const viewDefaults = pgTable(
  'view_defaults',
  {
    id: uuid().primaryKey(),
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: 'restrict' }),
    tab: text().$type<ViewTab>().notNull(),
    display: jsonb().notNull(),
    updatedById: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    syncGroups: syncGroups(),
    createdAt: instant().notNull().defaultNow(),
    updatedAt: instant().notNull().defaultNow(),
  },
  (t) => [
    check('view_defaults_tab_check', oneOf(t.tab, VIEW_TABS)),
    uniqueIndex('view_defaults_team_tab_idx').on(t.teamId, t.tab),
    index('view_defaults_sync_groups_idx').using('gin', t.syncGroups),
  ],
);
