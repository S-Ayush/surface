/**
 * What sign-in reads and writes in Postgres (PLAN-001 S3), behind an interface so the routes are
 * unit-tested against a fake. Sessions, credentials and `auth_attempts` are server-only tables
 * (never synced), so plain SQL is right here; the repo layer is for synced tables only.
 */
import type { Membership, Role } from '@surface/domain';
import type pg from 'pg';
import { z } from 'zod';
import type { WithTransaction } from '../executor/transaction.js';
import { createSession, SESSION_TTL_MS, type CreatedSession, type NewSession } from './session.js';

export interface Credentials {
  readonly userId: string;
  readonly passwordHash: string;
}

/** A live session and what the actor is built from, read fresh on every request. */
export interface SessionRecord {
  readonly id: string;
  readonly userId: string;
  readonly workspaceId: string;
  readonly role: Role;
  readonly memberships: readonly Membership[];
  /** Every public team's id: their issues are visible to every active user (SPEC-011 §5.6). */
  readonly publicTeams: readonly string[];
  readonly lastUsedAt: Date;
}

/** What a password sign-in verified, outside any lock: who, by which email, against which hash. */
export interface VerifiedPassword {
  readonly userId: string;
  /** The (normalised) email the sign-in used. */
  readonly email: string;
  /** The exact stored string that argon2 accepted the password against. */
  readonly passwordHash: string;
}

export interface AuthStore {
  /** The password hash of an active user with this (lowercase) email. */
  credentials(email: string): Promise<Credentials | undefined>;
  /** Inserts a session and checks nothing. Sign-in must use `createVerifiedSession`. */
  createSession(session: NewSession): Promise<CreatedSession>;
  /**
   * The session of a password sign-in, created only if nothing changed since `verified` was
   * checked (SPEC-001 E15): one transaction that locks the user's row and the password row, checks
   * both again, inserts the session and ends `replaces` (the browser's previous session, Q11).
   * `undefined`, with nothing written, when the user is gone or inactive, has another email, or
   * the stored hash is not `verified.passwordHash`. Never runs argon2.
   */
  createVerifiedSession(
    session: NewSession,
    verified: VerifiedPassword,
    replaces?: string,
  ): Promise<CreatedSession | undefined>;
  /** The session with this token hash, unless it expired or its user was deactivated. */
  session(tokenHash: string, now: Date): Promise<SessionRecord | undefined>;
  /** Sliding expiry: the session lasts 30 days from now. */
  touch(sessionId: string, now: Date): Promise<void>;
  deleteSession(sessionId: string): Promise<void>;
}

const SessionRow = z.object({
  id: z.string(),
  user_id: z.string(),
  workspace_id: z.string(),
  role: z.enum(['admin', 'member']),
  last_used_at: z.date(),
  memberships: z.array(z.object({ teamId: z.string(), private: z.boolean() })),
  public_teams: z.array(z.string()),
});

// One round trip per request: the session, its user, the workspace, every team membership and
// every public team. Read each time, so joining or leaving a team, or a new public team, applies to
// the next request.
const SELECT_SESSION = `
  SELECT s.id, s.user_id, s.last_used_at, u.role,
         (SELECT w.id FROM workspace w) AS workspace_id,
         COALESCE((SELECT json_agg(json_build_object('teamId', m.team_id, 'private', t.private))
                     FROM team_memberships m JOIN teams t ON t.id = m.team_id
                    WHERE m.user_id = s.user_id), '[]'::json) AS memberships,
         COALESCE((SELECT json_agg(t.id ORDER BY t.id) FROM teams t WHERE NOT t.private),
                  '[]'::json) AS public_teams
    FROM sessions s JOIN users u ON u.id = s.user_id
   WHERE s.token_hash = $1 AND s.expires_at > $2 AND u.active`;

export function pgAuthStore(
  pool: Pick<pg.Pool, 'query'>,
  withTransaction?: WithTransaction,
): AuthStore {
  return {
    async credentials(email) {
      const { rows } = await pool.query<{ user_id: string; password_hash: string }>(
        `SELECT c.user_id, c.password_hash
           FROM users u JOIN user_credentials c ON c.user_id = u.id
          WHERE u.email = $1 AND u.active`,
        [email],
      );
      const row = rows[0];
      return row && { userId: row.user_id, passwordHash: row.password_hash };
    },

    createSession: (session) => createSession(pool, session),

    createVerifiedSession(session, verified, replaces) {
      // Optional only so tests can build a store to read with. Never falls back to an unlocked insert.
      if (withTransaction === undefined) {
        return Promise.reject(new Error('pgAuthStore needs a transaction runner to sign in.'));
      }
      // Rerun whole on a deadlock or serialization failure: locks, checks and a new token each time.
      return withTransaction((client) => signInInTransaction(client, session, verified, replaces));
    },

    async session(tokenHash, now) {
      const { rows } = await pool.query(SELECT_SESSION, [tokenHash, now]);
      if (rows[0] === undefined) return undefined;
      const row = SessionRow.parse(rows[0]);
      return {
        id: row.id,
        userId: row.user_id,
        workspaceId: row.workspace_id,
        role: row.role,
        memberships: row.memberships,
        publicTeams: row.public_teams,
        lastUsedAt: row.last_used_at,
      };
    },

    async touch(sessionId, now) {
      await pool.query('UPDATE sessions SET last_used_at = $2, expires_at = $3 WHERE id = $1', [
        sessionId,
        now,
        new Date(now.getTime() + SESSION_TTL_MS),
      ]);
    },

    async deleteSession(sessionId) {
      await pool.query('DELETE FROM sessions WHERE id = $1', [sessionId]);
    },
  };
}

/**
 * Which of a user's sessions end: every one (`{ all: true }`), every one but the caller's
 * (`{ except }`: "Revoke all others", a password change) or a single one (`{ only }`). Always
 * explicit: an actor without a session id must not turn "all but mine" into "all".
 */
export type SessionSelection =
  { readonly all: true } | { readonly except: string } | { readonly only: string };

/**
 * Deletes a user's sessions on `client`, the caller's transaction, and returns their ids so
 * their sockets can be closed once it commits. Only `userId`'s own sessions match, so the id of
 * someone else's session ends nothing. Session ids are compared as text, so a malformed one
 * from input matches nothing instead of failing the statement.
 */
export async function deleteUserSessions(
  client: Pick<pg.PoolClient, 'query'>,
  userId: string,
  which: SessionSelection,
): Promise<string[]> {
  const only = 'only' in which ? which.only : null;
  const except = 'except' in which ? which.except : null;
  const { rows } = await client.query<{ id: string }>(
    `DELETE FROM sessions
      WHERE user_id = $1
        AND ($2::text IS NULL OR id::text = $2)
        AND ($3::text IS NULL OR id::text <> $3)
      RETURNING id`,
    [userId, only, except],
  );
  return rows.map((row) => row.id);
}

/**
 * Steps 1-4 of SPEC-001 E15 on the caller's transaction (`READ COMMITTED`), in SPEC-060 §4.6's
 * order: user row, password row, sessions. Every statement is parameterised and selects named
 * columns, so no hash or token is ever in SQL text; the hash is only compared, never logged.
 */
async function signInInTransaction(
  client: Pick<pg.PoolClient, 'query'>,
  session: NewSession,
  verified: VerifiedPassword,
  replaces: string | undefined,
): Promise<CreatedSession | undefined> {
  // 1. Waits for any writer of the user's row (deactivation, role, profile, issueLink, a reset).
  const locked = await client.query('SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE', [
    verified.userId,
  ]);
  if (locked.rows.length === 0) return undefined;
  // 2. A new statement, so it takes a new snapshot after step 1's wait. FOR SHARE is the weakest
  // row lock that conflicts with a reset's `INSERT … ON CONFLICT DO UPDATE` (FOR NO KEY UPDATE) and
  // with `user.changePassword`'s `FOR UPDATE` and `UPDATE`; FOR KEY SHARE would not. After a wait
  // it returns the newest committed row. Two sign-ins share it, and step 1 already serialises them.
  const stored = await client.query<{ password_hash: string }>(
    'SELECT password_hash FROM user_credentials WHERE user_id = $1 FOR SHARE',
    [verified.userId],
  );
  // 3. Fresh reads under both locks.
  const user = await client.query<{ email: string; active: boolean }>(
    'SELECT email, active FROM users WHERE id = $1',
    [verified.userId],
  );
  const row = user.rows[0];
  if (row === undefined || !row.active || row.email !== verified.email) return undefined;
  if (stored.rows[0]?.password_hash !== verified.passwordHash) return undefined;
  // 4. The insert, then the swap of Q11, so both commit or neither does.
  const created = await createSession(client, session);
  if (replaces !== undefined) await client.query('DELETE FROM sessions WHERE id = $1', [replaces]);
  return created;
}
