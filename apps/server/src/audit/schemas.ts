/**
 * What an entry may hold, per action (SPEC-071 §4.2, §4.3). The writer checks `data` against
 * these and drops the whole `data` when it doesn't match. Every value is an enum, an id, a flag,
 * a number or a name our own code chose: no field can take text a person typed.
 */
import { AUDIT_ACTIONS, USER_ROLES, type AuditAction } from '@surface/domain';
import { z } from 'zod';

const reason = z.enum([
  'incorrect',
  'locked',
  'invalid_link',
  'password_reset',
  'password_change',
  'deactivated',
  'revoked',
]);
const role = z.enum(USER_ROLES);
/** A setting's value or a kind chosen by code, like `invite` or `csv`. */
const word = z.string().regex(/^[a-z_]{1,32}$/);
const flags = z.strictObject({ from: z.boolean(), to: z.boolean() });
const nothing = z.strictObject({});
const because = z.strictObject({ reason: reason.optional() });
const exported = z.strictObject({ kind: word.optional(), count: z.int().min(0).optional() });

export const AUDIT_DATA = {
  'auth.login': z.strictObject({ method: z.enum(['password', 'magic_link']).optional() }),
  'auth.login_failed': because,
  'auth.password_changed': because,
  'auth.password_reset': because,
  'auth.password_reset_failed': because,
  'auth.reset_link_created': nothing,
  'user.invited': z.strictObject({ role: role.optional() }),
  'invite.revoked': because,
  'user.joined': z.strictObject({ via: z.enum(['invite', 'signup', 'setup']).optional() }),
  'user.role_changed': z.strictObject({ from: role.optional(), to: role.optional() }),
  'user.deactivated': nothing,
  'user.reactivated': nothing,
  'team.privacy_changed': z.strictObject({ private: z.boolean().optional() }),
  'team.member_added': z.strictObject({ userId: z.uuid(), byAdmin: z.boolean().optional() }),
  'team.member_removed': z.strictObject({ userId: z.uuid(), byAdmin: z.boolean().optional() }),
  'workspace.updated': z.strictObject({
    changes: z.array(z.enum(['name', 'logo'])).optional(),
  }),
  'workspace.signup_policy_changed': z.strictObject({ from: word.optional(), to: word.optional() }),
  'api_key.created': because,
  'api_key.revoked': because,
  'api_settings.updated': z.strictObject({
    changes: z
      .strictObject({ memberKeysEnabled: flags.optional(), mcpEnabled: flags.optional() })
      .optional(),
  }),
  'issue.purged': nothing,
  'project.purged': nothing,
  'document.purged': nothing,
  'issues.exported': exported,
  'workspace.exported': exported,
  'issues.imported': exported,
  'backup.restored': z.strictObject({ backupAt: z.iso.datetime().optional() }),
  'operation.executed': z.strictObject({
    operation: z.string().regex(/^[a-z][A-Za-z]{0,40}\.[a-z][A-Za-z]{0,40}$/),
    count: z.int().min(0),
  }),
} satisfies Record<AuditAction, z.ZodType>;

/**
 * Events about content (§5): hidden from an Admin outside a private team they touch. Entries about
 * membership, privacy and people are shown in full.
 */
export const CONTENT_ACTIONS: readonly AuditAction[] = AUDIT_ACTIONS.filter((action) =>
  [
    'issue.purged',
    'project.purged',
    'document.purged',
    'operation.executed',
    'issues.exported',
    'issues.imported',
  ].includes(action),
);
