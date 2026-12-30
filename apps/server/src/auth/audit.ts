/**
 * Audit events (SPEC-001 §10, PLAN-001 S9): one log line per security-relevant action, in one shape,
 * so the M7 audit log can be built on them and an operator can grep them now (`"audit":true`).
 *
 * Never the email, password, token or cookie: an email typed into the password field would land
 * in the log, and the log is not the place for credentials (CLAUDE.md rule 6). Users are named by
 * id; the request's own log line carries its id (`reqId`) for anything else.
 */
import type { AuditAction } from '@surface/domain';
import type { FastifyBaseLogger } from 'fastify';

/** Every event, stored and logged (SPEC-071 §4.2): the list is `AUDIT_ACTIONS` in the domain. */
export type AuditEvent = AuditAction;

export interface AuditFields {
  /** The user the event is about: who signed in or failed to, who joined, whose role changed. */
  readonly userId?: string;
  /** Who did it, when that is someone else (an Admin changing a role, inviting). */
  readonly actorId?: string;
  /** The client address as the server sees it (`request.ip`, behind a trusted proxy its client's). */
  readonly ip?: string;
  /** The session a sign-in created. An id, never the token. */
  readonly sessionId?: string;
  /** Why it failed, or how it came about: `incorrect`, `locked`, `setup`, `invite`. */
  readonly reason?: string;
  /**
   * How someone signed in or tried to. `password_change` and `api_key_create` are a current
   * password checked by `user.changePassword` and by `apiKey.create` (`auth.login_failed`).
   */
  readonly method?: 'password' | 'magic_link' | 'password_change' | 'api_key_create';
  /** Seconds until a locked-out sign-in may try again. */
  readonly retryAfter?: number;
  /** For `user.role_changed`. */
  readonly from?: string;
  readonly to?: string;
  /** For `issue.purged` (SPEC-015 §4.5): the issue, its team and number. Never the title. */
  readonly issueId?: string;
  readonly teamId?: string;
  readonly number?: number;
  /**
   * For `api_key.revoked` (SPEC-060 §6.2): the key's id, never its name, prefix, hash or secret.
   * `userId` is the owner and `actorId` who did it (absent for a reset, which has no signed-in
   * actor).
   */
  readonly apiKeyId?: string;
  /** For `api_key.revoked`: `'full'` for full access, otherwise the key's permissions. */
  readonly permissions?: readonly string[] | 'full';
  readonly allowDestructive?: boolean;
  /**
   * For `api_settings.updated` (SPEC-060 §6.2): each setting that changed, with its old and new
   * value. Settings are on/off switches, never text.
   */
  readonly changes?:
    | Readonly<Record<string, { readonly from: boolean; readonly to: boolean }>>
    /** For `workspace.updated`: the names of the fields that changed, never their values. */
    | readonly string[];
  /** The ids and facts the stored entry takes (SPEC-071 §4.2, `audit/store.ts`). */
  readonly inviteId?: string;
  readonly role?: string;
  readonly via?: 'invite' | 'signup' | 'setup';
  readonly projectId?: string;
  readonly documentId?: string;
  readonly workspaceId?: string;
  readonly teamIds?: readonly string[];
  readonly private?: boolean;
  readonly byAdmin?: boolean;
  readonly kind?: string;
  readonly count?: number;
  readonly backupAt?: string;
}

/** One line, as an operation's handler records it for after the commit (`ctx.audit`). */
export interface AuditLine {
  readonly event: AuditEvent;
  readonly fields: AuditFields;
  readonly message: string;
}

const FAILURES: ReadonlySet<AuditEvent> = new Set([
  'auth.login_failed',
  'auth.password_reset_failed',
]);

/** Logs `event` at `info`, or `warn` for a failure. */
export function audit(
  log: Pick<FastifyBaseLogger, 'info' | 'warn'>,
  event: AuditEvent,
  fields: AuditFields,
  message: string,
): void {
  const line = { audit: true, event, ...fields };
  if (FAILURES.has(event)) log.warn(line, message);
  else log.info(line, message);
}

/** The facts of a key an audit line may carry: never its name, prefix, hash or secret. */
export interface AuditedApiKey {
  readonly id: string;
  readonly userId: string;
  readonly permissions: readonly string[] | null;
  readonly allowDestructive: boolean;
}

/**
 * The `api_key.created` or `api_key.revoked` line for one key made or revoked by an operation
 * (SPEC-060 §6.2): the key id, the owner, who did it, the permissions and `allowDestructive`.
 * Hand it to `ctx.audit`, which the executor writes once the operation commits.
 */
export function apiKeyLine(
  event: 'api_key.created' | 'api_key.revoked',
  key: AuditedApiKey,
  actorId: string,
): AuditLine {
  return {
    event,
    fields: {
      apiKeyId: key.id,
      userId: key.userId,
      actorId,
      permissions: key.permissions === null ? 'full' : key.permissions,
      allowDestructive: key.allowDestructive,
    },
    message: event === 'api_key.created' ? 'api key created' : 'api key revoked',
  };
}

/**
 * The `api_key.revoked` lines for keys revoked by a password reset or change (SPEC-060 §6.2): one
 * per key, ids and facts only. Call it after the transaction commits (a route) or hand each to
 * `ctx.audit` (an operation, which the executor writes after its commit).
 */
export function apiKeyRevokedLines(
  keys: readonly {
    readonly id: string;
    readonly userId: string;
    readonly permissions: readonly string[] | null;
    readonly allowDestructive: boolean;
  }[],
  {
    reason,
    actorId,
  }: { readonly reason: 'password_reset' | 'password_change'; readonly actorId?: string },
): AuditLine[] {
  return keys.map((key) => ({
    event: 'api_key.revoked',
    fields: {
      apiKeyId: key.id,
      userId: key.userId,
      ...(actorId === undefined ? {} : { actorId }),
      permissions: key.permissions === null ? 'full' : key.permissions,
      allowDestructive: key.allowDestructive,
      reason,
    },
    message: 'api key revoked',
  }));
}
