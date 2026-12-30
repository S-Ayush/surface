/**
 * The installation's status and the test email (SPEC-072 §6; PLAN-072 S4). Admins only and
 * session-only. Nothing here is synced, and nothing names a team, an issue, a person, a path or a
 * credential: the output schema is the whole of what the System page may show (§5, AC-14).
 */
import { z } from 'zod';
import { defineOperation } from '../define.js';
import { Timestamp } from './shared.js';

/** Each part is read by itself: one that fails is `null` and the rest is returned (§6). */
export const SystemStatusSchema = z.object({
  version: z.string(),
  commit: z.string(),
  /** The newest applied migration. */
  schema: z.string().nullable(),
  startedAt: Timestamp,
  database: z
    .object({ ok: z.boolean(), version: z.string(), bytes: z.number().int().nonnegative() })
    .nullable(),
  email: z
    .object({
      configured: z.boolean(),
      host: z.string().nullable(),
      port: z.number().int().nullable(),
      from: z.string().nullable(),
      lastSuccessAt: Timestamp.nullable(),
      lastFailureAt: Timestamp.nullable(),
      /** A short code such as `EAUTH`, never what the SMTP server said. */
      lastErrorCode: z.string().nullable(),
    })
    .nullable(),
  backup: z
    .object({
      /** The daily `HH:MM` times in UTC; `null` when backups are off. */
      schedule: z.array(z.string()).nullable(),
      retention: z.number().int().positive(),
      overdue: z.boolean(),
      lastSuccess: z
        .object({
          at: Timestamp,
          kind: z.enum(['auto', 'manual']),
          fileName: z.string().nullable(),
          bytes: z.number().int().nonnegative().nullable(),
          /** Uploaded files the backup left out because they were missing or damaged. */
          skipped: z.number().int().nonnegative(),
        })
        .nullable(),
      lastFailure: z.object({ at: Timestamp, errorCode: z.string() }).nullable(),
      running: z.boolean(),
    })
    .nullable(),
  storage: z
    .object({
      uploadsBytes: z.number().int().nonnegative(),
      uploadsCount: z.number().int().nonnegative(),
      backupsBytes: z.number().int().nonnegative(),
      freeBytes: z.number().int().nonnegative(),
    })
    .nullable(),
});

export const systemGet = defineOperation({
  name: 'system.get',
  kind: 'query',
  domain: 'platform',
  summary: 'Get the system status',
  description:
    'Returns the state of this Surface installation: version, database, email, backups and storage. A part that can’t be read is null. No passwords, addresses of the database, or anything about teams or issues. Admins only, from a signed-in browser.',
  keywords: ['system status', 'server health', 'backup status', 'version'],
  input: z.object({}),
  output: SystemStatusSchema,
  permission: (p) => p.admin(),
  destructive: false,
  sessionOnly: true,
  examples: [{}],
});

export const systemSendTestEmail = defineOperation({
  name: 'system.sendTestEmail',
  kind: 'mutation',
  domain: 'platform',
  summary: 'Send a test email',
  description:
    'Queues a test email to your own address, to check that email works. Needs SMTP set up. At most 5 an hour. Admins only, from a signed-in browser. system.get says afterwards whether it was sent.',
  keywords: ['send test email', 'check smtp', 'test email settings', 'email not arriving'],
  input: z.object({}),
  output: z.object({ queued: z.literal(true) }),
  permission: (p) => p.admin(),
  destructive: false,
  sessionOnly: true,
  examples: [{}],
  ui: { title: 'Send test email', icon: 'mail', contexts: ['global'], shortcut: null },
  // Nothing in the replica changes: the email is queued on the server.
  optimistic: () => undefined,
});
