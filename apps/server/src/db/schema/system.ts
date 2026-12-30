/**
 * Server-only tables about the installation itself (SPEC-072 §4.2). Never synced, so written
 * directly, not through the repo layer.
 */
import { sql } from 'drizzle-orm';
import { bigint, check, index, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { instant } from './workspace.js';

export const BACKUP_KINDS = ['auto', 'manual'] as const;
export type BackupKind = (typeof BACKUP_KINDS)[number];

export const backupRuns = pgTable(
  'backup_runs',
  {
    id: uuid().primaryKey(),
    kind: text().$type<BackupKind>().notNull(),
    status: text().$type<'running' | 'succeeded' | 'failed'>().notNull(),
    startedAt: instant().notNull().defaultNow(),
    finishedAt: instant(),
    fileName: text(),
    bytes: bigint({ mode: 'number' }),
    errorCode: text(),
    /** Uploads a successful backup left out: missing or damaged on disk (§4.4). */
    skippedFiles: integer().notNull().default(0),
    version: text().notNull(),
  },
  (t) => [
    check('backup_runs_kind_check', sql`${t.kind} in ('auto', 'manual')`),
    check('backup_runs_status_check', sql`${t.status} in ('running', 'succeeded', 'failed')`),
    index('backup_runs_started_at_idx').on(t.startedAt),
  ],
);

/**
 * One row per key (SPEC-072 §4.2): `email` (the email worker, S4), `restore` (when a backup was
 * last restored) and `relations` (the tables this database's Surface owns).
 */
export const systemStatus = pgTable('system_status', {
  key: text().primaryKey(),
  value: jsonb().notNull(),
  updatedAt: instant().notNull().defaultNow(),
});
