// `apiKey.create` (SPEC-060 §3.1, §4.2, §4.6 rule 2, §6.1; PLAN-060 S3b; ADR-0032).
//
// Order, which is the spec's and must not change:
//   1. Reserve the password attempt (its own connection), **before any lock**.
//   2. Lock the owner's `users` row `FOR NO KEY UPDATE` (`lockUserRow`), so a password reset or a
//      password change that revokes keys and this create run one after the other (E13).
//   3. In **new statements** (READ COMMITTED sees what committed while this waited): the session's
//      id and expiry, that the owner is active, and the owner's current role. A reset or a
//      password change from another session ends the session; the create then fails with
//      `UNAUTHENTICATED`, and no key made before or during the reset survives it.
//   4. The current password, while the lock is held (shared with `user.changePassword`).
//   5. The role read in step 3 decides what a Member may do: the setting row `FOR SHARE` (Members
//      only), then the Admin permission. An Admin made a Member while this waited is a Member now (E24).
//   6. Count the active keys (50 at most), then insert.
// The lock order is user, then password, then settings, then keys (SPEC-060 §4.6). The insert
// adds no foreign-key lock on a team: `team_ids` is an array column and Postgres has no array
// foreign keys, so a team that stops being visible meanwhile just matches nothing (§4.1).
//
// The secret is made here, returned once and never stored: only its SHA-256 and a display prefix
// are. It is in no log, error, event, audit line or stored result (`secretOutput`).
import {
  KEY_PERMISSIONS,
  type KeyPermission,
  type RefEntity,
  type ResolvedRef,
} from '@surface/domain';
import { API_KEYS_MAX_ACTIVE, apiKeyCreate } from '@surface/operations';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { lockUserRow, newApiKeyToken, runOnTx } from '../../auth/api-keys.js';
import { apiKeyLine } from '../../auth/audit.js';
import { apiKeys } from '../../db/schema/index.js';
import { uuidv7 } from '../../db/uuidv7.js';
import { handler } from '../../executor/context.js';
import { isRetryable, postgresCode } from '../../executor/transaction.js';
import { SurfaceError } from '../../executor/errors.js';
import { visibleTeamIds } from '../invites/shared.js';
import { checkCurrentPassword, reservePasswordCheck } from '../users/password-check.js';
import { actorUserId } from '../users/self.js';
import { apiKeyOutput, auditedKey, isKeyPermission } from './shared.js';

export const SESSION_ENDED = 'Your session has ended. Sign in again.';
export const KEYS_OFF_FOR_MEMBERS = 'An Admin has turned off API keys for Members.';
export const ADMIN_PERMISSION_ADMINS_ONLY =
  'Only Admins can create keys with the Admin permission.';
export const TOO_MANY_KEYS = `You have ${API_KEYS_MAX_ACTIVE} API keys. Revoke one you don't use first.`;

const UserState = z.object({ role: z.enum(['admin', 'member']), active: z.boolean() });
const Setting = z.object({ member_keys_enabled: z.boolean() });
const Count = z.object({ n: z.coerce.number().int() });

function invalid(path: string, message: string): SurfaceError {
  return new SurfaceError('INVALID_INPUT', message, { issues: [{ path: [path], message }] });
}

/**
 * The permissions column: **null only for full access**, otherwise a non-empty list of different,
 * known values. Never derived from a missing value: the input schema gives `["read"]` when
 * `permissions` is left out, and anything else that isn't a valid list is refused here (a second
 * wall behind the schema and the table's CHECK).
 */
export function permissionsColumn(value: unknown): KeyPermission[] | null {
  if (value === 'full') return null;
  if (!Array.isArray(value) || value.length === 0) {
    throw invalid('permissions', 'Choose at least one permission, or "full" for full access');
  }
  const list: unknown[] = value;
  const known = list.filter(isKeyPermission);
  if (known.length !== list.length || known.length > KEY_PERMISSIONS.length) {
    throw invalid(
      'permissions',
      'Choose permissions from: read, write, admin, create_issues, create_comments',
    );
  }
  if (new Set(known).size !== known.length)
    throw invalid('permissions', 'Choose each permission once');
  return known;
}

/**
 * The team ids column: **null only when `teams` was left out** (every team). A list that was given
 * must have been resolved to as many different, real ids: a null id, a nested list, a repeat, an
 * empty list or more than 50 are refused, and a reference the executor didn't resolve never turns
 * into "every team" (a null entry passes the table's CHECK, so this is the wall).
 */
export function teamIdsColumn(given: unknown, resolved: ResolvedRef | undefined): string[] | null {
  if (given === undefined) return null;
  if (!Array.isArray(given) || given.length === 0) {
    throw invalid('teams', 'Choose at least one team, or leave teams out for all teams');
  }
  if (given.length > 50) throw invalid('teams', 'Choose 50 teams or fewer');
  const rows: readonly RefEntity[] =
    resolved === undefined ? [] : 'id' in resolved ? [resolved] : resolved;
  const ids: unknown[] = rows.map((row) => row.id);
  if (ids.length !== given.length) throw new Error('A team reference was not resolved');
  const strings = ids.filter((id): id is string => typeof id === 'string' && id !== '');
  if (strings.length !== ids.length) throw invalid('teams', 'Choose teams by key or id');
  if (new Set(strings).size !== strings.length) throw invalid('teams', 'Choose each team once');
  return strings;
}

export default handler(apiKeyCreate, async (ctx, input) => {
  const userId = actorUserId(ctx);
  const sessionId = ctx.actor.sessionId;
  // A key must be made from a session (it is session-only), whose existence is checked below.
  if (sessionId === undefined) throw new SurfaceError('UNAUTHENTICATED', SESSION_ENDED);
  // Refused before anything is reserved or locked, and without the password in play.
  const permissions = permissionsColumn(input.permissions);
  const teamIds = teamIdsColumn(input.teams, ctx.refs['teams']);
  const canWrite =
    permissions === null || permissions.includes('write') || permissions.includes('admin');
  if (input.allowDestructive && !canWrite) {
    throw invalid('allowDestructive', 'Destructive actions need full access, Write or Admin');
  }

  const user = await ctx.query.get('User', userId);
  if (user === undefined) throw new SurfaceError('UNAUTHENTICATED', SESSION_ENDED);
  // 1. Reserved before any lock: a wrong guess counts even though the refusal rolls this back.
  const check = await reservePasswordCheck(ctx, userId, user.email, 'api_key_create');

  const run = runOnTx(ctx.tx);
  // 2. The owner's user row first (rule 1). Gone means the account is gone.
  if (!(await lockUserRow(run, userId))) throw new SurfaceError('UNAUTHENTICATED', SESSION_ENDED);

  // 3. New statements, after the lock.
  const now = ctx.now();
  const session = await run(
    sql`SELECT id FROM sessions WHERE id = ${sessionId} AND user_id = ${userId} AND expires_at > ${now}`,
  );
  if (session.length === 0) throw new SurfaceError('UNAUTHENTICATED', SESSION_ENDED);
  const [state] = (await run(sql`SELECT role, active FROM users WHERE id = ${userId}`)).map((r) =>
    UserState.parse(r),
  );
  if (state === undefined || !state.active)
    throw new SurfaceError('UNAUTHENTICATED', SESSION_ENDED);

  // 4. The current password, while the lock is held.
  await checkCurrentPassword(ctx, check, input.currentPassword);

  // 5. The role just read, not the one the request started with (E24).
  if (state.role === 'member') {
    // FOR SHARE: waits for an Admin changing the setting, and the other way round (E12).
    const [setting] = (
      await run(sql`SELECT member_keys_enabled FROM api_settings WHERE id = 1 FOR SHARE`)
    ).map((r) => Setting.parse(r));
    if (setting === undefined || !setting.member_keys_enabled) {
      throw new SurfaceError('FORBIDDEN', KEYS_OFF_FOR_MEMBERS);
    }
    if (permissions?.includes('admin') === true) {
      throw new SurfaceError('FORBIDDEN', ADMIN_PERMISSION_ADMINS_ONLY);
    }
  }

  // 6. At most 50 active keys. Two creates at once can't both pass: the lock above serialises them.
  const [counted] = (
    await run(
      sql`SELECT count(*) AS n FROM api_keys WHERE user_id = ${userId} AND revoked_at IS NULL`,
    )
  ).map((r) => Count.parse(r));
  if ((counted?.n ?? 0) >= API_KEYS_MAX_ACTIVE) throw new SurfaceError('CONFLICT', TOO_MANY_KEYS);

  const token = newApiKeyToken();
  // Both lists are always set here, explicitly: an omitted column would be NULL, which means
  // full access (`permissions`) or every team (`team_ids`).
  const [row] = await ctx.tx
    .insert(apiKeys)
    .values({
      id: uuidv7(),
      userId,
      name: input.name,
      prefix: token.prefix,
      keyHash: token.keyHash,
      permissions,
      allowDestructive: input.allowDestructive,
      teamIds,
      createdAt: now,
    })
    .returning()
    .catch((error: unknown) => {
      // A failed insert (a duplicate hash is the likely one) must not carry its parameters (the
      // hash, the name) or Postgres's `detail` (which quotes the row) out of this handler: Drizzle
      // puts them in `message`, `stack` and `params` (CLAUDE.md rule 6; SPEC-060 §6.2). A
      // serialization failure or deadlock goes on unchanged, because the executor reruns those.
      if (isRetryable(error)) throw error;
      throw new Error(`The API key was not stored (SQLSTATE ${postgresCode(error) ?? 'unknown'})`);
    });
  if (row === undefined) throw new Error('The API key was not stored');

  const audited = auditedKey(row);
  ctx.emit({
    type: 'api_key.created',
    subject: { type: 'api_key', id: row.id },
    data: {
      userId,
      permissions: audited.permissions === null ? 'full' : audited.permissions,
      allowDestructive: row.allowDestructive,
    },
  });
  const line = apiKeyLine('api_key.created', audited, userId);
  ctx.audit(line.event, line.fields, line.message);

  // The caller chose these teams from the ones they see, so every one is visible to them.
  const visible = await visibleTeamIds(ctx, teamIds ?? []);
  return { key: apiKeyOutput(row, visible), secret: token.token };
});
