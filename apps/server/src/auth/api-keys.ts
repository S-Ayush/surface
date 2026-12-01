/**
 * API key tokens and the one store method S3a needs: revoking (PLAN-060 S3a, SPEC-060 §4.1, §4.2,
 * §4.5, §4.6; ADR-0032). Creating, listing and signing in with a key come in S3b and S4.
 *
 * - A token is `sfc_` and 32 random bytes in base64url: 43 characters after the prefix, 47 in
 *   all, with 256 bits of entropy, so a fast hash is enough (unlike for a password).
 * - Only its SHA-256 (hex) and an 8-character display prefix are stored. **Neither the token nor
 *   its hash ever reaches a log, an error or an output**: nothing here logs, and a failure names
 *   no value.
 * - `api_keys` is a server-only table, so plain SQL on the caller's transaction (the repo layer
 *   is for synced tables only, CLAUDE.md rule 2).
 */
import { createHash, randomBytes } from 'node:crypto';
import { PgDialect } from 'drizzle-orm/pg-core';
import { sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { z } from 'zod';

/** What every token starts with, and so the start of every stored prefix. */
export const API_KEY_TOKEN_PREFIX = 'sfc_';
/** 32 random bytes in base64url, without padding. */
export const API_KEY_RANDOM_LENGTH = 43;
export const API_KEY_TOKEN_LENGTH = API_KEY_TOKEN_PREFIX.length + API_KEY_RANDOM_LENGTH;
/** `sfc_` and the first 4 characters of the random part (SPEC-060 §4.1). */
export const API_KEY_DISPLAY_PREFIX_LENGTH = API_KEY_TOKEN_PREFIX.length + 4;

const TOKEN_SHAPE = new RegExp(`^${API_KEY_TOKEN_PREFIX}[A-Za-z0-9_-]{${API_KEY_RANDOM_LENGTH}}$`);

export interface NewApiKeyToken {
  /** Shown once, to its owner. Never stored or logged. */
  readonly token: string;
  /** SHA-256 of `token`, hex: the column `key_hash`. */
  readonly keyHash: string;
  /** For display only, never for lookup. */
  readonly prefix: string;
}

/** SHA-256 of a whole token, hex, as stored in `key_hash`. */
export function hashApiKeyToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** A fresh token from `crypto.randomBytes` (CLAUDE.md: never `Math.random()` for tokens). */
export function newApiKeyToken(): NewApiKeyToken {
  const token = `${API_KEY_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
  return {
    token,
    keyHash: hashApiKeyToken(token),
    prefix: token.slice(0, API_KEY_DISPLAY_PREFIX_LENGTH),
  };
}

/**
 * Whether a string has a token's exact shape. A value that doesn't is refused without a
 * database lookup (SPEC-060 §4.3). Passing this proves nothing about the key: it may not exist.
 */
export function isApiKeyTokenShape(value: string): boolean {
  return TOKEN_SHAPE.test(value);
}

// --- Revoking ----------------------------------------------------------------------------------

/** Why keys were revoked in bulk: the `reason` of the `api_key.revoked` audit line (§6.2). */
export type BulkRevokeReason = 'password_reset' | 'password_change';

/** What an audit line needs about a key that was just revoked. Never the name, prefix or hash. */
export interface RevokedApiKey {
  readonly id: string;
  readonly userId: string;
  /** Null is full access. */
  readonly permissions: readonly string[] | null;
  readonly allowDestructive: boolean;
}

const RevokedRow = z.object({
  id: z.string(),
  user_id: z.string(),
  permissions: z.array(z.string()).nullable(),
  allow_destructive: z.boolean(),
});

/**
 * Runs one statement on a transaction and returns its rows. Two adapters below, because the
 * password reset has a `pg` client and an operation's handler has a Drizzle transaction, and the
 * SQL must be the same text in both.
 */
export type RunSql = (statement: SQL) => Promise<readonly unknown[]>;

const DIALECT = new PgDialect({ casing: 'snake_case' });

/** For a caller that holds a `pg` client (a route's `withTransaction`). */
export function runOnClient(db: Pick<pg.PoolClient, 'query'>): RunSql {
  return async (statement) => {
    const { sql: text, params } = DIALECT.sqlToQuery(statement);
    const { rows } = await db.query<Record<string, unknown>>(text, params);
    return rows;
  };
}

/** For a handler (`ctx.tx`). */
export function runOnTx(tx: Pick<NodePgDatabase, 'execute'>): RunSql {
  return async (statement) => {
    const result = await tx.execute(statement);
    return result.rows;
  };
}

/**
 * Locks the user's row `FOR NO KEY UPDATE` (SPEC-060 §4.6 rule 1): `issueLink` and drafts lock it
 * the same way, so a reset, a password change that revokes keys and key creation wait for each
 * other and for those, while a foreign-key check (a new session or key) doesn't wait for them.
 * False when the row is gone.
 */
export async function lockUserRow(run: RunSql, userId: string): Promise<boolean> {
  const rows = await run(sql`SELECT 1 AS locked FROM users WHERE id = ${userId} FOR NO KEY UPDATE`);
  return rows.length > 0;
}

/**
 * Revokes every active key of `userId`, in the caller's transaction, and returns what was
 * revoked so the caller can write one audit line per key after it commits (SPEC-060 §4.5, §6.2).
 *
 * - **A statement of its own, run after the caller holds the user lock.** Under READ COMMITTED a
 *   statement sees what had committed when it started, so a key another transaction created
 *   under that lock before this one got it is revoked here (SPEC-060 §4.6, E13).
 * - Rows are locked in id order, then updated, so two bulk revokes can't wait on each other, and
 *   a key a concurrent `apiKey.revoke` is changing is rechecked after the wait and skipped:
 *   it is revoked once, and only the call that changed it reports it (§4.6 rule 6, E8).
 * - **`FOR NO KEY UPDATE`, never `FOR UPDATE`:** since migration 0019 an `issue_history` row made
 *   by a key takes `FOR KEY SHARE` on that key's row (its foreign key), and `FOR UPDATE` conflicts
 *   with that. The update changes no key column (`id`, `key_hash`), so Postgres takes
 *   `NO KEY UPDATE` on the row anyway; this lock still excludes another revoke of the same key
 *   and doesn't make a history insert wait (the same reason as PLAN-022 S1 for team rows).
 * - `revokedById` is the owner for a password change and `null` for a reset (SPEC-060 §4.1).
 * - Keys of other users, and keys already revoked, are never touched, and nothing is deleted.
 */
export async function revokeUserApiKeys(
  run: RunSql,
  userId: string,
  { at, revokedById }: { readonly at: Date; readonly revokedById: string | null },
): Promise<RevokedApiKey[]> {
  const rows = await run(sql`
    UPDATE api_keys
       SET revoked_at = ${at}, revoked_by_id = ${revokedById}
     WHERE id IN (SELECT id FROM api_keys
                   WHERE user_id = ${userId} AND revoked_at IS NULL
                   ORDER BY id FOR NO KEY UPDATE)
       AND revoked_at IS NULL
    RETURNING id, user_id, permissions, allow_destructive`);
  return rows
    .map((row) => RevokedRow.parse(row))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((row) => ({
      id: row.id,
      userId: row.user_id,
      permissions: row.permissions,
      allowDestructive: row.allow_destructive,
    }));
}
