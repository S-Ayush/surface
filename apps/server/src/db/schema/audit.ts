/**
 * The audit log (SPEC-071 §4.1). **Server-only**: it never goes through `sync/repo.ts`, adds no
 * `sync_log` rows and reaches clients only through `audit.list`. Rows are inserted
 * (`audit/store.ts`) and deleted by the prune job, never updated. No foreign keys, so a purge
 * never changes an entry.
 */
import { sql } from 'drizzle-orm';
import { index, inet, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { instant } from './workspace.js';

export const auditLog = pgTable(
  'audit_log',
  {
    /** UUIDv7, made by the server. */
    id: uuid().primaryKey(),
    occurredAt: instant().notNull(),
    action: text().notNull(),
    actorKind: text().notNull(),
    actorId: uuid(),
    /** The key that acted, for `api` and `mcp`. */
    apiKeyId: uuid(),
    ip: inet(),
    targetType: text(),
    targetId: uuid(),
    /** Teams the event touches, for the private-team rule at read time (§5). */
    teamIds: uuid()
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    /** Only the keys allowed per action (`audit/schemas.ts`). */
    data: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [
    index('audit_log_occurred_idx').on(t.occurredAt.desc(), t.id.desc()),
    index('audit_log_action_idx').on(t.action, t.occurredAt.desc()),
    index('audit_log_actor_idx').on(t.actorId, t.occurredAt.desc()),
    // The target filter, and the private-team check across one record's entries (§5).
    index('audit_log_target_idx').on(t.targetType, t.targetId),
  ],
);
