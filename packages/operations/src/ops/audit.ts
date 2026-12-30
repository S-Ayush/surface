/**
 * The audit log (SPEC-071 §6; PLAN-071 S3). Entries are server-only: never synced, read through
 * `audit.list` by Admins. Domain `platform`.
 *
 * It keeps SPEC-071's own page shape (`entries`, `nextCursor`, newest first) instead of the list
 * conventions, and takes a raw `target.id` the server never resolves, since the record may be
 * gone (ADR-0040, both exceptions).
 */
import {
  AUDIT_ACTIONS,
  AUDIT_ACTOR_KINDS,
  AUDIT_TARGET_TYPES,
  UserRefIncludingInactive,
} from '@surface/domain';
import { z } from 'zod';
import { defineOperation } from '../define.js';
import { Timestamp } from './shared.js';

export const AUDIT_LIMIT_DEFAULT = 50;
export const AUDIT_LIMIT_MAX = 100;

export const AuditEntrySchema = z.object({
  id: z.uuid(),
  occurredAt: Timestamp,
  /** One of `AUDIT_ACTIONS`, or the raw name an older server doesn't know (E-9). */
  action: z.string(),
  actorKind: z.enum(AUDIT_ACTOR_KINDS),
  actor: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  apiKeyId: z.uuid().nullable(),
  ip: z.string().nullable(),
  /** `label` is read from the current rows; null when the record is gone. */
  target: z
    .object({
      type: z.enum(AUDIT_TARGET_TYPES),
      id: z.uuid().nullable(),
      label: z.string().nullable(),
    })
    .nullable(),
  data: z.record(z.string(), z.unknown()),
  /** A private team's content: only the time, person, source and event are given (§5). */
  detailHidden: z.boolean(),
});
export type AuditEntryOutput = z.output<typeof AuditEntrySchema>;

export const auditList = defineOperation({
  name: 'audit.list',
  kind: 'query',
  domain: 'platform',
  summary: 'List the audit log',
  description:
    'Security events of the last year, newest first: sign-ins, people, roles, teams, API keys, purges and changes made by API or MCP. Filter by actions, actor, actorKind, from, to (exclusive), ip or target. Content entries of a private team you are not in have detailHidden true. Admins only.',
  keywords: ['audit log', 'security events', 'who did what', 'sign-in history', 'failed logins'],
  input: z
    .object({
      actions: z.array(z.enum(AUDIT_ACTIONS)).min(1).max(AUDIT_ACTIONS.length).optional(),
      actor: UserRefIncludingInactive.optional(),
      actorKind: z.enum(AUDIT_ACTOR_KINDS).optional(),
      from: Timestamp.optional(),
      to: Timestamp.optional(),
      ip: z
        .union([z.ipv4(), z.ipv6()], { error: 'Enter one IP address, like 203.0.113.7' })
        .optional(),
      target: z.object({ type: z.enum(AUDIT_TARGET_TYPES), id: z.uuid() }).optional(),
      cursor: z.string().min(1).max(200).optional(),
      limit: z.int().min(1).max(AUDIT_LIMIT_MAX).default(AUDIT_LIMIT_DEFAULT),
    })
    .refine((i) => !i.from || !i.to || Date.parse(i.from) <= Date.parse(i.to), {
      path: ['from'],
      message: '“from” must be before “to”',
    }),
  output: z.object({ entries: z.array(AuditEntrySchema), nextCursor: z.string().nullable() }),
  permission: (p) => p.admin() && p.allTeamsKey('read the audit log'),
  keyPermission: 'admin',
  destructive: false,
  opaqueIds: ['target.id'],
  examples: [{}, { actions: ['auth.login', 'auth.login_failed'], limit: 10 }],
});
