/**
 * The `cycles` table (SPEC-032 §4.1): the eager `Cycle` model. Synced: written only through
 * `sync/repo.ts`. Groups are the team's. That a team's cycles don't overlap (INV-15) is checked
 * by the writers under the team row's lock; the database holds "at most one active or closing".
 */
import { CYCLE_STATES, type CycleState } from '@surface/domain';
import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { instant, oneOf, syncGroups, teams } from './workspace.js';

export const cycles = pgTable(
  'cycles',
  {
    id: uuid().primaryKey(),
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: 'restrict' }),
    number: integer().notNull(),
    name: text(),
    description: text(),
    startsAt: instant().notNull(),
    endsAt: instant().notNull(),
    state: text().$type<CycleState>().notNull().default('upcoming'),
    completedAt: instant(),
    /** Numbers only (§4.5), written once by the close. */
    snapshot: jsonb(),
    syncGroups: syncGroups(),
    createdAt: instant().notNull().defaultNow(),
    updatedAt: instant().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('cycles_team_number_idx').on(t.teamId, t.number),
    uniqueIndex('cycles_team_open_idx')
      .on(t.teamId)
      .where(sql`${t.state} IN ('active', 'closing')`),
    // The tick's two reads: cycles to close by end, cycles to activate by start.
    index('cycles_state_ends_at_idx').on(t.state, t.endsAt),
    index('cycles_state_starts_at_idx').on(t.state, t.startsAt),
    index('cycles_sync_groups_idx').using('gin', t.syncGroups),
    check('cycles_state_check', oneOf(t.state, CYCLE_STATES)),
    check('cycles_number_check', sql`${t.number} >= 1`),
    check('cycles_dates_check', sql`${t.endsAt} > ${t.startsAt}`),
  ],
);
