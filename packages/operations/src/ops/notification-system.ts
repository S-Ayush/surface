/**
 * The Inbox's two job operations (SPEC-040 §5.2; PLAN-040 S3). Both are `systemOnly`: only the
 * `notification-fanout` and `notification-prune` workers call them.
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
