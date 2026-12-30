/**
 * The Inbox's job operations (SPEC-040 §5.2, §6.1; PLAN-040 S3, S8). All are `systemOnly`: only the
 * `notification-fanout`, `notification-prune` and `notification-digest` workers call them.
 */
import { z } from 'zod';
import { defineOperation } from '../define.js';

export const notificationFanOut = defineOperation({
  name: 'notification.fanOut',
  kind: 'mutation',
  domain: 'personal',
  summary: 'Write the notifications of one domain event (the fan-out job)',
  description:
    'Writes or updates the Inbox row of each user one event concerns and who can still see the issue or project. Running it again changes nothing. Only the fan-out job calls it. notified counts the rows written.',
  keywords: ['notify subscribers', 'inbox fan-out'],
  input: z.object({ event: z.uuid() }),
  output: z.object({ notified: z.number().int().nonnegative() }),
  systemOnly: true,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ event: '01930000-0000-7000-8000-000000000e01' }],
});

export const notificationPrune = defineOperation({
  name: 'notification.prune',
  kind: 'mutation',
  domain: 'personal',
  summary: 'Delete one user’s old notifications (the daily prune job)',
  description:
    'Deletes rows read more than 90 days ago, then keeps at most 2,000, removing the oldest read ones first. Only the prune job calls it. deleted counts the rows removed.',
  keywords: ['prune inbox', 'old notifications'],
  input: z.object({ user: z.uuid() }),
  output: z.object({ deleted: z.number().int().nonnegative() }),
  systemOnly: true,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ user: '01930000-0000-7000-8000-000000000001' }],
});

export const notificationSendDigest = defineOperation({
  name: 'notification.sendDigest',
  kind: 'mutation',
  domain: 'personal',
  summary: 'Email one user what they have not read (the digest job)',
  description:
    'Queues one email listing the user’s unread notifications that no digest has covered, once they are old enough, and records the time so none is sent twice. Only the digest job calls it. notifications counts the rows in the email, 0 when nothing was due.',
  keywords: ['email digest', 'notification email'],
  input: z.object({ user: z.uuid() }),
  output: z.object({ notifications: z.number().int().nonnegative() }),
  systemOnly: true,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ user: '01930000-0000-7000-8000-000000000001' }],
});

export const notificationSkipDigests = defineOperation({
  name: 'notification.skipDigests',
  kind: 'mutation',
  domain: 'personal',
  summary: 'Move digest clocks to now (the digest job)',
  description:
    'Records that everything up to now is not to be emailed: every user’s clock while email isn’t set up, or with inactiveOnly the clocks of deactivated users, so neither is sent a backlog later. Only the digest job calls it. users counts the clocks moved; pending, without inactiveOnly, those who had unread notifications newer than theirs.',
  keywords: ['email digest', 'no smtp'],
  input: z.object({ inactiveOnly: z.boolean().optional() }),
  output: z.object({
    users: z.number().int().nonnegative(),
    pending: z.number().int().nonnegative(),
  }),
  systemOnly: true,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{}, { inactiveOnly: true }],
});
