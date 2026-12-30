/**
 * The audit log's events (SPEC-071 §4.2), shared by the server's writer, `audit.list` and the
 * page's sentences. All are listed at once, so later plans don't edit this file.
 */
export const AUDIT_ACTIONS = [
  'auth.login',
  'auth.login_failed',
  'auth.password_changed',
  'auth.password_reset',
  'auth.password_reset_failed',
  'auth.reset_link_created',
  'user.invited',
  'invite.revoked',
  'user.joined',
  'user.role_changed',
  'user.deactivated',
  'user.reactivated',
  'team.privacy_changed',
  'team.member_added',
  'team.member_removed',
  'workspace.updated',
  'workspace.signup_policy_changed',
  'api_key.created',
  'api_key.revoked',
  'api_settings.updated',
  'issue.purged',
  'project.purged',
  'document.purged',
  'issues.exported',
  'workspace.exported',
  'issues.imported',
  'backup.restored',
  'operation.executed',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const AUDIT_ACTOR_KINDS = ['user', 'api', 'mcp', 'system', 'anonymous'] as const;
export type AuditActorKind = (typeof AUDIT_ACTOR_KINDS)[number];

export const AUDIT_TARGET_TYPES = [
  'user',
  'team',
  'issue',
  'project',
  'document',
  'api_key',
  'invite',
  'workspace',
] as const;
export type AuditTargetType = (typeof AUDIT_TARGET_TYPES)[number];

/** Entries are pruned after this many days (SPEC-071 §4.5). */
export const AUDIT_RETENTION_DAYS = 365;
