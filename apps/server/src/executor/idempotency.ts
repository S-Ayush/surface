/**
 * `clientMutationId` idempotency for API and MCP mutations (SPEC-003 §9, AC-8). Sync clients use
 * `(clientId, seq)` instead (SPEC-002).
 *
 * The mutation's transaction claims `(actor, id)` first. A concurrent repeat blocks on that row
 * until the first transaction ends: after a commit it replays the stored result, after a
 * rollback it claims the id itself. So a mutation runs at most once per id, without locks
 * beyond the row's own.
 */
import { syncGroupsFor, type Actor, type Membership } from '@surface/domain';
import { MAX_CLIENT_MUTATION_ID_LENGTH, type AnyOperation } from '@surface/operations';
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Queryable } from '../db/pool.js';
import { SurfaceError } from './errors.js';
import {
  accessToStore,
  currentAccess,
  readStoredAccess,
  type CurrentAccess,
  type StoredAccess,
  type StoredEntry,
} from './idempotency-rules.js';

export const IDEMPOTENCY_TTL_HOURS = 24;

export interface StoredResult {
  readonly result: unknown;
  readonly lastSyncId: number | undefined;
}

export type Claim =
  { readonly claimed: true } | { readonly replay: StoredResult; readonly entry: StoredEntry };

/** Who the id belongs to, or `undefined` for actors without one (system). */
export function idempotencyOwner(actor: Actor): string | undefined {
  if (actor.apiKey) return `key:${actor.apiKey.id}`;
  return actor.userId === undefined ? undefined : `user:${actor.userId}`;
}

/**
 * What `record` stores of `def`'s output: nothing when it holds a secret shown once (an invite or
 * reset link, whose hash alone is stored: SPEC-001 §6.2; S9 security review L1).
 */
export function storedOutput(def: AnyOperation, output: unknown): unknown {
  return def.secretOutput === undefined ? output : null;
}

/** A replay can't show an output that wasn't stored: it is refused, saying what to do instead. */
export function checkReplayable(def: AnyOperation): void {
  if (def.secretOutput !== undefined) {
    throw new SurfaceError('CONFLICT', def.secretOutput.replayMessage);
  }
}

export function checkClientMutationId(id: string): void {
  if (id.length === 0 || id.length > MAX_CLIENT_MUTATION_ID_LENGTH) {
    const message = `clientMutationId must be 1–${MAX_CLIENT_MUTATION_ID_LENGTH} characters. Use a UUID.`;
    throw new SurfaceError('INVALID_INPUT', message, {
      issues: [{ path: ['clientMutationId'], message }],
    });
  }
}

/** Claims the id for this transaction, or returns the result stored by an earlier one. */
export async function claim(
  tx: NodePgDatabase,
  owner: string,
  clientMutationId: string,
  operation: string,
  inputHash: string | undefined,
): Promise<Claim> {
  // Insert, or take over an expired entry. A fresh entry from another transaction makes this
  // wait for it, then return no row.
  const claimed = await tx.execute(sql`
    INSERT INTO api_idempotency (actor_id, client_mutation_id, operation, input_hash)
    VALUES (${owner}, ${clientMutationId}, ${operation}, ${inputHash ?? null})
    ON CONFLICT (actor_id, client_mutation_id) DO UPDATE
      SET operation = excluded.operation, input_hash = excluded.input_hash,
          owner_role = NULL, visible_groups = NULL,
          result = NULL, last_sync_id = NULL, created_at = now()
      WHERE api_idempotency.created_at < now() - make_interval(hours => ${IDEMPOTENCY_TTL_HOURS})
    RETURNING 1`);
  if (claimed.rows.length > 0) return { claimed: true };

  const { rows } = await tx.execute<{
    operation: string;
    result: unknown;
    last_sync_id: string | null;
    input_hash: string | null;
    owner_role: unknown;
    visible_groups: unknown;
  }>(sql`
    SELECT operation, result, last_sync_id, input_hash, owner_role, visible_groups
    FROM api_idempotency
    WHERE actor_id = ${owner} AND client_mutation_id = ${clientMutationId}`);
  const stored = rows[0];
  if (stored === undefined) {
    // Expired and pruned between the two statements: rare enough to ask for a retry.
    throw new SurfaceError('CONFLICT', 'This change was retried at the same time. Try again.');
  }
  if (stored.operation !== operation) {
    const message = `clientMutationId "${clip(clientMutationId)}" was already used for ${stored.operation}. Use a new id for each change.`;
    throw new SurfaceError('INVALID_INPUT', message, {
      issues: [{ path: ['clientMutationId'], message }],
    });
  }
  return {
    replay: {
      result: stored.result,
      lastSyncId: stored.last_sync_id === null ? undefined : Number(stored.last_sync_id),
    },
    entry: {
      operation: stored.operation,
      inputHash: stored.input_hash ?? undefined,
      access: readStoredAccess(stored.owner_role, stored.visible_groups),
    },
  };
}

/**
 * The access to store with a result: the groups the caller could see before the change plus the
 * ones they can see after it, both narrowed to the key's teams (SPEC-061 §4.7). "After" matters
 * for a change that gives its caller access, like `team.create`: without it, losing that team
 * later wouldn't hide the stored result. Read in the change's own transaction, after it ran.
 */
export async function accessToRecord(
  tx: NodePgDatabase,
  actor: Actor,
): Promise<StoredAccess | undefined> {
  const before = accessToStore(actor);
  const userId = actor.userId;
  if (before === undefined || userId === undefined) return before;
  const { rows } = await tx.execute<{
    memberships: Membership[] | null;
    public_teams: string[] | null;
  }>(sql`
    SELECT COALESCE((SELECT json_agg(json_build_object('teamId', m.team_id, 'private', t.private))
                       FROM team_memberships m JOIN teams t ON t.id = m.team_id
                      WHERE m.user_id = ${userId}), '[]'::json) AS memberships,
           COALESCE((SELECT json_agg(t.id) FROM teams t WHERE NOT t.private),
                    '[]'::json) AS public_teams`);
  const memberships = rows[0]?.memberships ?? [];
  const after = currentAccess({
    ...actor,
    groups: syncGroupsFor(userId, memberships),
    publicTeams: rows[0]?.public_teams ?? [],
    memberOf: memberships.map((m) => m.teamId),
  });
  return { role: before.role, groups: [...new Set([...before.groups, ...after.groups])].sort() };
}

/** Stores the result in the claiming transaction, so it commits with the change. */
/**
 * The caller's access for deciding what a replay may show (SPEC-061 §4.7). Read again here,
 * after the claim: a retry waits in the claim for as long as the first call runs, and the actor
 * was built before that, so a removal or a demotion committed meanwhile is not in it. Only what
 * both the actor and the database still allow counts.
 */
export async function replayAccess(tx: NodePgDatabase, actor: Actor): Promise<CurrentAccess> {
  const sent = currentAccess(actor);
  const userId = actor.userId;
  if (userId === undefined) return sent;
  const { rows } = await tx.execute<{
    role: string;
    active: boolean;
    memberships: Membership[];
    public_teams: string[];
  }>(sql`
    SELECT u.role, u.active,
           COALESCE((SELECT json_agg(json_build_object('teamId', m.team_id, 'private', t.private))
                       FROM team_memberships m JOIN teams t ON t.id = m.team_id
                      WHERE m.user_id = u.id), '[]'::json) AS memberships,
           COALESCE((SELECT json_agg(t.id) FROM teams t WHERE NOT t.private),
                    '[]'::json) AS public_teams
      FROM users u
     WHERE u.id = ${userId}`);
  const row = rows[0];
  if (row === undefined || !row.active) return { ...sent, role: 'member', groups: [] };
  const fresh = currentAccess({
    ...actor,
    groups: syncGroupsFor(userId, row.memberships),
    publicTeams: row.public_teams,
    memberOf: row.memberships.map((m) => m.teamId),
  });
  const still = new Set<string>(fresh.groups);
  return {
    role: row.role === 'admin' ? sent.role : 'member',
    groups: sent.groups.filter((group) => still.has(group)),
  };
}

export async function record(
  tx: NodePgDatabase,
  owner: string,
  clientMutationId: string,
  result: unknown,
  lastSyncId: number | undefined,
  access: StoredAccess | undefined,
): Promise<void> {
  const groups = access === undefined ? null : sql.param([...access.groups]);
  await tx.execute(sql`
    UPDATE api_idempotency
    SET result = ${JSON.stringify(result)}::json, last_sync_id = ${lastSyncId ?? null},
        owner_role = ${access?.role ?? null}, visible_groups = ${groups}::text[]
    WHERE actor_id = ${owner} AND client_mutation_id = ${clientMutationId}`);
}

/** Deletes expired entries; the `idempotency.prune` job runs it. Returns how many. */
export async function pruneIdempotency(db: Queryable): Promise<number> {
  const { rowCount } = await db.query(
    `DELETE FROM api_idempotency WHERE created_at < now() - make_interval(hours => $1)`,
    [IDEMPOTENCY_TTL_HOURS],
  );
  return rowCount ?? 0;
}

function clip(text: string): string {
  return text.length > 60 ? `${text.slice(0, 60)}…` : text;
}
