/**
 * Signing in with an API key (PLAN-060 S4, SPEC-060 §4.3, §4.4, ADR-0032).
 *
 * `CredentialAuth` is the one resolver the operation, file and sync routes use. It asks
 * `credentialFor` which credential the request uses: a key (then the cookie is never looked at,
 * so no session is read, extended or created) or the session. A key request is answered with an
 * actor or with `INVALID_KEY`; a session request with an actor or nothing.
 *
 * - **One query per request** reads the key, its owner, and the owner's current role,
 *   memberships and the public teams, as the session query does, so a revoked key, a role change
 *   or leaving a private team applies from the next request. A request that has passed
 *   authentication may finish (E7).
 * - A token with the wrong length or characters is refused without a lookup.
 * - **Neither the token nor its hash is ever logged** or put in an error: nothing here names a
 *   value, and a failure logs the key's id only.
 * - `lastUsedAt` moves at most every 5 minutes, by a conditional update that doesn't delay the
 *   request. The column is server-only, so no `sync_log` row is needed (SPEC-060 §4.4).
 */
import {
  KEY_PERMISSIONS,
  userActor,
  type Actor,
  type KeyPermission,
  type Role,
} from '@surface/domain';
import type { FastifyRequest } from 'fastify';
import type pg from 'pg';
import type { Logger } from 'pino';
import { z } from 'zod';
import type { ActorResolver } from '../http/ops.js';
import { loggableError } from '../executor/log-error.js';
import { hashApiKeyToken, isApiKeyTokenShape } from './api-keys.js';
import {
  credentialFor,
  INVALID_KEY,
  isMcpArea,
  type InvalidKey,
  type KeyArea,
} from './credential.js';
import type { SessionAuth } from './sessions.js';

/** `last_used_at` moves at most this often (SPEC-060 §4.4). */
export const KEY_TOUCH_EVERY_MS = 5 * 60 * 1000;

/** A live key with what its actor is built from, read fresh on every request. */
export interface ApiKeyRecord {
  readonly keyId: string;
  readonly userId: string;
  readonly role: Role;
  readonly memberships: readonly { readonly teamId: string; readonly private: boolean }[];
  readonly publicTeams: readonly string[];
  /** Null is full access. */
  readonly permissions: readonly KeyPermission[] | null;
  /** Null is every team. */
  readonly teamIds: readonly string[] | null;
  readonly allowDestructive: boolean;
  readonly lastUsedAt: Date | null;
}

export interface ApiKeyStore {
  /** The key with this token hash, unless it is revoked or its owner is inactive. */
  lookup(keyHash: string): Promise<ApiKeyRecord | undefined>;
  /** Sets `last_used_at` to `now` if it is older than `olderThan` (or null). Never revives a key. */
  touch(keyId: string, now: Date, olderThan: Date): Promise<void>;
}

const KeyRow = z.object({
  id: z.string(),
  user_id: z.string(),
  role: z.enum(['admin', 'member']),
  // An empty list is refused, never read as "no limit" (the table's CHECK stops it too).
  permissions: z.array(z.enum(KEY_PERMISSIONS)).min(1).nullable(),
  team_ids: z.array(z.string()).nullable(),
  allow_destructive: z.boolean(),
  last_used_at: z.date().nullable(),
  memberships: z.array(z.object({ teamId: z.string(), private: z.boolean() })),
  public_teams: z.array(z.string()),
});

// One indexed lookup on the hash, with the owner's memberships and every public team, like
// `SELECT_SESSION`. The owner must be active and the key not revoked.
const SELECT_KEY = `
  SELECT k.id, k.user_id, u.role, k.permissions, k.team_ids, k.allow_destructive, k.last_used_at,
         COALESCE((SELECT json_agg(json_build_object('teamId', m.team_id, 'private', t.private))
                     FROM team_memberships m JOIN teams t ON t.id = m.team_id
                    WHERE m.user_id = k.user_id), '[]'::json) AS memberships,
         COALESCE((SELECT json_agg(t.id ORDER BY t.id) FROM teams t WHERE NOT t.private),
                  '[]'::json) AS public_teams
    FROM api_keys k JOIN users u ON u.id = k.user_id
   WHERE k.key_hash = $1 AND k.revoked_at IS NULL AND u.active`;

export function pgApiKeyStore(pool: Pick<pg.Pool, 'query'>): ApiKeyStore {
  return {
    async lookup(keyHash) {
      const { rows } = await pool.query(SELECT_KEY, [keyHash]);
      if (rows[0] === undefined) return undefined;
      const row = KeyRow.parse(rows[0]);
      return {
        keyId: row.id,
        userId: row.user_id,
        role: row.role,
        memberships: row.memberships,
        publicTeams: row.public_teams,
        permissions: row.permissions,
        teamIds: row.team_ids,
        allowDestructive: row.allow_destructive,
        lastUsedAt: row.last_used_at,
      };
    },

    async touch(keyId, now, olderThan) {
      await pool.query(
        `UPDATE api_keys SET last_used_at = $2
          WHERE id = $1 AND revoked_at IS NULL AND (last_used_at IS NULL OR last_used_at < $3)`,
        [keyId, now, olderThan],
      );
    },
  };
}

/** Who a file route serves: the user and the actor, from a session or from a key. */
export interface Caller {
  readonly userId: string;
  readonly actor: Actor;
}

/** `surface_api_key_auth_total{outcome}`: no key or user label (SPEC-060 §10). */
export type KeyAuthOutcome = 'ok' | 'rejected';

export interface CredentialAuthOptions {
  readonly now?: () => Date;
  readonly log?: Pick<Logger, 'warn' | 'error'>;
}

export class CredentialAuth {
  readonly #sessions: SessionAuth;
  /** Absent in tests that build no key store: every `sfc_` header is then an invalid key. */
  readonly #keys: ApiKeyStore | undefined;
  readonly #now: () => Date;
  readonly #log: Pick<Logger, 'warn' | 'error'> | undefined;
  readonly #pending = new WeakMap<FastifyRequest, Promise<Caller | InvalidKey>>();
  readonly #touches = new Set<Promise<void>>();
  #count: ((outcome: KeyAuthOutcome) => void) | undefined;

  constructor(
    sessions: SessionAuth,
    keys: ApiKeyStore | undefined,
    options: CredentialAuthOptions = {},
  ) {
    this.#sessions = sessions;
    this.#keys = keys;
    this.#now = options.now ?? (() => new Date());
    this.#log = options.log;
  }

  /** Where the outcome of each key request is counted; set once the metrics registry exists. */
  useMetrics(count: (outcome: KeyAuthOutcome) => void): void {
    this.#count = count;
  }

  /** The caller of a request, `INVALID_KEY` for a key that doesn't work, or nobody. */
  async caller(request: FastifyRequest): Promise<Caller | InvalidKey | undefined> {
    const credential = credentialFor(request);
    // An MCP address without a key: nobody, and the cookie is never looked at (SPEC-061 §4.2).
    if (credential.use === 'none') return undefined;
    if (credential.use === 'session') {
      const session = await this.#sessions.session(request);
      return session === undefined ? undefined : { userId: session.userId, actor: session.actor };
    }
    let pending = this.#pending.get(request);
    if (pending === undefined) {
      pending = this.#byKey(credential.token, credential.area);
      this.#pending.set(request, pending);
    }
    return pending;
  }

  readonly resolveActor: ActorResolver = async (request) => {
    const caller = await this.caller(request);
    if (caller === undefined || 'invalidKey' in caller) return caller;
    return caller.actor;
  };

  /** Waits for the `last_used_at` updates that are running: for tests and for shutdown. */
  async settled(): Promise<void> {
    await Promise.all([...this.#touches]);
  }

  async #byKey(token: string, area: KeyArea): Promise<Caller | InvalidKey> {
    // A token of the wrong shape can't exist: no lookup (SPEC-060 §4.3).
    let record: ApiKeyRecord | undefined;
    try {
      record = isApiKeyTokenShape(token)
        ? await this.#keys?.lookup(hashApiKeyToken(token))
        : undefined;
    } catch (error) {
      // A failed query's error carries its parameters, which here is the key's hash. Log it the
      // way the executor does and throw a fresh error, so Fastify's handler logs nothing else.
      const safe = loggableError(error);
      this.#log?.error({ err: safe }, 'could not look up an API key');
      // The caught error is left off as `cause` on purpose: its parameters hold the hash.
      // eslint-disable-next-line preserve-caught-error
      throw new Error('Could not look up the API key.', { cause: safe });
    }
    if (record === undefined) {
      this.#count?.('rejected');
      return INVALID_KEY;
    }
    this.#count?.('ok');
    this.#touch(record);
    return {
      userId: record.userId,
      actor: userActor({
        userId: record.userId,
        role: record.role,
        memberships: record.memberships,
        publicTeams: record.publicTeams,
        via: {
          kind: isMcpArea(area) ? 'mcp' : 'api',
          apiKey: {
            id: record.keyId,
            permissions: record.permissions,
            teamIds: record.teamIds,
            allowDestructive: record.allowDestructive,
            // The address, not the stored key, makes a request read-only (SPEC-061 §4.3).
            ...(area === 'mcp-readonly' ? { readOnly: true } : {}),
          },
        },
      }),
    };
  }

  #touch(record: ApiKeyRecord): void {
    const now = this.#now();
    const olderThan = new Date(now.getTime() - KEY_TOUCH_EVERY_MS);
    if (record.lastUsedAt !== null && record.lastUsedAt >= olderThan) return;
    // Not awaited: the request goes on, and the next one tries again if this fails.
    const run = (this.#keys?.touch(record.keyId, now, olderThan) ?? Promise.resolve()).catch(
      (error: unknown) => {
        this.#log?.warn(
          { reason: error instanceof Error ? error.name : 'error', apiKeyId: record.keyId },
          'could not record the key’s last use',
        );
      },
    );
    this.#touches.add(run);
    void run.finally(() => this.#touches.delete(run));
  }
}
