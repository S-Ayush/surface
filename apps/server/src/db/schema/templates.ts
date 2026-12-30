/**
 * Issue templates (PLAN-044 S1, SPEC-044 §4): the eager `Template` model. Synced: written only
 * through `sync/repo.ts`. `ON DELETE RESTRICT`: a later team delete must remove them through the
 * repo (one `D` each), never by a cascade the sync log can't see.
 */
import { TEMPLATE_KINDS, type TemplateKind } from '@surface/domain/model';
import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { instant, oneOf, syncGroups, teams, users } from './workspace.js';

export const templates = pgTable(
  'templates',
  {
    id: uuid().primaryKey(),
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: 'restrict' }),
    name: text().notNull(),
    note: text().notNull().default(''),
    kind: text().$type<TemplateKind>().notNull().default('issue'),
    data: jsonb().notNull(),
    creatorId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    syncGroups: syncGroups(),
    createdAt: instant().notNull().defaultNow(),
    updatedAt: instant().notNull().defaultNow(),
  },
  (t) => [
    check('templates_kind_check', oneOf(t.kind, TEMPLATE_KINDS)),
    check('templates_name_check', sql`char_length(${t.name}) BETWEEN 1 AND 80`),
    check('templates_note_check', sql`char_length(${t.note}) <= 255`),
    // INV (SPEC-044 §4): names are unique per team, ignoring case.
    uniqueIndex('templates_team_name_idx').on(t.teamId, sql`lower(${t.name})`),
    index('templates_sync_groups_idx').using('gin', t.syncGroups),
  ],
);
