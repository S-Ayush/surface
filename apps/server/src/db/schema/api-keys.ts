/**
 * Personal API keys and their settings (PLAN-060 S3a, SPEC-060 §4.1, §6.1, ADR-0032).
 *
 * Both tables are **server-only**: they never go through `sync/repo.ts`, add no `sync_log` rows
 * and reach clients only through `apiKey.*` and `apiSettings.*`. A key's `last_used_at` changes
 * whenever it is used, which is why it can't sit on a synced table (SPEC-060 Q1).
 *
 * Rows of `api_keys` are never deleted: `issue_history.api_key_id` points at them, and a revoked
 * key is a row with `revoked_at` set. The two foreign keys from here to `users` are
 * `ON DELETE RESTRICT`, like the other tables'; `issue_history.api_key_id` names no action
 * (Postgres then uses `NO ACTION`). M7 may deactivate a user but never deletes one.
 *
 * The migration that creates these tables is `0019_api_keys.sql` (generated, then edited by hand
 * before its first commit; PLAN-060 S3a "As built" says what it holds and that it hasn't been applied).
 */
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  pgTable,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { instant, users } from './workspace.js';

/**
 * A key's permissions (SPEC-060 §5.6): `read`, `write`, `admin`, `create_issues` and
 * `create_comments`. Null on the row means **full access**, never "none".
 */
export const API_KEY_PERMISSION_VALUES = [
  'read',
  'write',
  'admin',
  'create_issues',
  'create_comments',
] as const;

/** `'read', 'write', …` for the CHECKs. Our constants, not input. */
const permissionList = sql.raw(API_KEY_PERMISSION_VALUES.map((v) => `'${v}'`).join(', '));

export const apiKeys = pgTable(
  'api_keys',
  {
    /** UUIDv7, made by the server. */
    id: uuid().primaryKey(),
    /** The owner. Never changes. */
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    /** 1–64 characters, trimmed (the operation's input rule). */
    name: text().notNull(),
    /** `sfc_` and the first 4 characters of the random part. Display only, never for lookup. */
    prefix: text().notNull(),
    /** SHA-256 of the whole token, hex. Never in an output, an event or a log. */
    keyHash: text().notNull(),
    /** Null means full access. Otherwise 1–5 different values, enforced by the CHECK below. */
    permissions: text().array(),
    allowDestructive: boolean().notNull().default(false),
    /** Null means every team. An empty array never means anything: the CHECK refuses it. */
    teamIds: uuid().array(),
    createdAt: instant().notNull().defaultNow(),
    lastUsedAt: instant(),
    revokedAt: instant(),
    /** Null after a password reset or a deactivation (SPEC-060 §4.5). */
    revokedById: uuid().references(() => users.id, { onDelete: 'restrict' }),
  },
  (t) => [
    uniqueIndex('api_keys_key_hash_idx').on(t.keyHash),
    // The 50-key count, the list and a reset's revoke read one user's active keys.
    index('api_keys_user_active_idx')
      .on(t.userId)
      .where(sql`${t.revokedAt} IS NULL`),
    // Empty, unknown or repeated permissions are refused. A CHECK can't hold a subquery, so
    // "no repeats" is: the number of distinct allowed values present equals the array's length.
    check(
      'api_keys_permissions_check',
      sql`${t.permissions} IS NULL OR (
        cardinality(${t.permissions}) >= 1
        AND ${t.permissions} <@ ARRAY[${permissionList}]::text[]
        AND cardinality(${t.permissions}) = (
          ('read' = ANY(${t.permissions}))::int
          + ('write' = ANY(${t.permissions}))::int
          + ('admin' = ANY(${t.permissions}))::int
          + ('create_issues' = ANY(${t.permissions}))::int
          + ('create_comments' = ANY(${t.permissions}))::int
        )
      )`,
    ),
    // `allow_destructive` only with full access, Write or Admin.
    check(
      'api_keys_allow_destructive_check',
      sql`NOT ${t.allowDestructive} OR ${t.permissions} IS NULL OR ${t.permissions} && ARRAY['write', 'admin']::text[]`,
    ),
    check('api_keys_team_ids_check', sql`${t.teamIds} IS NULL OR cardinality(${t.teamIds}) >= 1`),
    // Who revoked it only makes sense for a revoked key.
    check('api_keys_revoked_check', sql`${t.revokedById} IS NULL OR ${t.revokedAt} IS NOT NULL`),
  ],
);

/** Workspace API settings (SPEC-060 §6.1). One row, seeded by the migration; server-only. */
export const apiSettings = pgTable(
  'api_settings',
  {
    id: smallint().primaryKey().default(1),
    /** "Members can create API keys" (SPEC-060 Q2). On by default. */
    memberKeysEnabled: boolean().notNull().default(true),
    updatedAt: instant().notNull().defaultNow(),
  },
  () => [check('api_settings_single_row_check', sql`id = 1`)],
);
