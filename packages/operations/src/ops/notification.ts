/**
 * The Inbox actions (SPEC-040 §4.4, §4.5, §6; PLAN-040 S4). Each acts on the actor's own rows. None
 * is on the undo stack.
 */
import {
  mergeNotificationSettings,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_TYPES,
  notificationState,
  snoozeProblem,
  TRIAGE_OUTCOMES,
} from '@surface/domain';
import { z } from 'zod';
import { defineOperation } from '../define.js';
import { connectionOf, listInput } from '../list.js';
import { OptimisticRefusal, type OptimisticStore, type StoreRow } from '../optimistic.js';
import { IssueSummarySchema } from './issue.js';
import { Timestamp } from './shared.js';

/** At most this many rows in one `markRead` or `delete`. */
export const NOTIFICATION_BATCH_LIMIT = 200;

const Ids = z
  .array(z.uuid('Use notification ids'))
  .min(1, 'Give at least one notification.')
  .max(NOTIFICATION_BATCH_LIMIT, `Name up to ${NOTIFICATION_BATCH_LIMIT} notifications.`);

const Entry = z.object({
  type: z.enum(NOTIFICATION_TYPES),
  actorId: z.uuid().nullable(),
  commentId: z.uuid().nullable(),
  statusId: z.uuid().nullable(),
  outcome: z.enum(TRIAGE_OUTCOMES).nullable(),
  at: Timestamp,
});

export const NotificationSchema = z.object({
  id: z.uuid(),
  type: z.enum(NOTIFICATION_TYPES),
  /** Null: the system. */
  actor: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  entries: z.array(Entry),
  eventCount: z.int().min(1),
  lastEventAt: Timestamp,
  readAt: Timestamp.nullable(),
  snoozedUntil: Timestamp.nullable(),
  issue: IssueSummarySchema.nullable(),
  project: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  document: z.object({ id: z.uuid(), title: z.string() }).nullable(),
});

const switches = Object.fromEntries(
  NOTIFICATION_CATEGORIES.map((name) => [name, z.boolean()]),
) as Record<(typeof NOTIFICATION_CATEGORIES)[number], z.ZodBoolean>;
const InboxSwitches = z.object(switches);
const EmailSwitches = z.object({ enabled: z.boolean(), ...switches });

export const NotificationSettingsSchema = z.object({
  inbox: InboxSwitches,
  email: EmailSwitches,
});

// ---------------------------------------------------------------------------------------------
// Optimistic helpers

const text = (row: StoreRow | undefined, field: string): string | undefined => {
  const value = row?.[field];
  return typeof value === 'string' ? value : undefined;
};

/** The actor's own row, when the store holds it. */
function own(store: OptimisticStore, id: string): StoreRow | undefined {
  const me = text(store.get('User', 'me'), 'id');
  const row = store.get('Notification', id);
  return me !== undefined && text(row, 'userId') === me ? row : undefined;
}

function ownRows(store: OptimisticStore): readonly StoreRow[] {
  const me = text(store.get('User', 'me'), 'id');
  return me === undefined ? [] : store.find('Notification', { userId: me });
}

/** `markAllRead` and `deleteRead` leave snoozed rows alone. */
function stateOf(row: StoreRow, now: Date) {
  return notificationState(
    {
      readAt: text(row, 'readAt') ?? null,
      snoozedUntil: text(row, 'snoozedUntil') ?? null,
      lastEventAt: text(row, 'lastEventAt') ?? '',
    },
    now,
  );
}

// ---------------------------------------------------------------------------------------------

export const notificationList = defineOperation({
  name: 'notification.list',
  kind: 'query',
  domain: 'personal',
  summary: 'List your inbox',
  description:
    'Returns your notifications, newest first, with the issue or project each is about. unread keeps unread ones; includeSnoozed adds snoozed ones; notifications names particular rows. filter, orderBy and includeArchived are not supported.',
  keywords: ['inbox', 'notifications', 'unread'],
  input: z
    .object({
      ...listInput,
      unread: z.boolean().optional(),
      includeSnoozed: z.boolean().optional(),
      notifications: Ids.max(100, 'Name up to 100 notifications.').optional(),
    })
    .superRefine((input, ctx) => {
      for (const [field, given] of [
        ['filter', input.filter !== undefined],
        ['orderBy', input.orderBy !== undefined],
        ['includeArchived', input.includeArchived],
      ] as const) {
        if (given) {
          ctx.addIssue({
            code: 'custom',
            path: [field],
            message: `The inbox has a fixed order and no filter. Leave ${field} out.`,
          });
        }
      }
    }),
  output: connectionOf(NotificationSchema),
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ unread: true }],
});

export const notificationMarkRead = defineOperation({
  name: 'notification.markRead',
  kind: 'mutation',
  domain: 'personal',
  summary: 'Mark notifications read or unread',
  description:
    'Marks your notifications read, or unread with read: false. Ids that are already gone are skipped.',
  keywords: ['mark read', 'mark unread', 'inbox'],
  input: z.object({ notifications: Ids, read: z.boolean().default(true) }),
  output: z.object({}),
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ notifications: ['01930000-0000-7000-8000-000000000b01'], read: false }],
  optimistic: (store, input) => {
    const now = store.now.toISOString();
    for (const id of input.notifications) {
      const row = own(store, id);
      if (row === undefined || (text(row, 'readAt') !== undefined) === input.read) continue;
      store.patch('Notification', id, { readAt: input.read ? now : null, updatedAt: now });
    }
  },
});

export const notificationMarkAllRead = defineOperation({
  name: 'notification.markAllRead',
  kind: 'mutation',
  domain: 'personal',
  summary: 'Mark your whole inbox read',
  description: 'Marks every unread notification read. Snoozed ones are left as they are.',
  keywords: ['mark all read', 'clear inbox', 'inbox'],
  input: z.object({}),
  output: z.object({ count: z.int().min(0) }),
  permission: (p) => p.any() && p.allTeamsKey('mark the whole inbox read'),
  destructive: false,
  examples: [{}],
  optimistic: (store) => {
    const now = store.now.toISOString();
    for (const row of ownRows(store)) {
      const id = text(row, 'id');
      if (id === undefined || stateOf(row, store.now) !== 'unread') continue;
      store.patch('Notification', id, { readAt: now, updatedAt: now });
    }
  },
});

export const notificationSnooze = defineOperation({
  name: 'notification.snooze',
  kind: 'mutation',
  domain: 'personal',
  summary: 'Snooze a notification',
  description:
    'Hides a notification until a time at most a year ahead, after which it is unread again. until: null ends the snooze.',
  keywords: ['snooze', 'remind later', 'inbox'],
  input: z.object({
    notification: z.uuid('Use a notification id'),
    until: z.iso.datetime({ offset: true }).nullable(),
  }),
  output: z.object({}),
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ notification: '01930000-0000-7000-8000-000000000b01', until: null }],
  optimistic: (store, input) => {
    if (input.until !== null) {
      const problem = snoozeProblem(input.until, store.now);
      if (problem !== undefined) throw new OptimisticRefusal(problem);
    }
    if (own(store, input.notification) === undefined) return;
    store.patch('Notification', input.notification, {
      snoozedUntil: input.until,
      ...(input.until === null ? {} : { readAt: null }),
      updatedAt: store.now.toISOString(),
    });
  },
});

export const notificationDelete = defineOperation({
  name: 'notification.delete',
  kind: 'mutation',
  domain: 'personal',
  summary: 'Delete notifications',
  description: 'Deletes your notifications for good. Ids that are already gone are skipped.',
  keywords: ['delete notification', 'dismiss', 'inbox'],
  input: z.object({ notifications: Ids }),
  output: z.object({}),
  permission: (p) => p.any(),
  destructive: true,
  examples: [{ notifications: ['01930000-0000-7000-8000-000000000b01'] }],
  optimistic: (store, input) => {
    for (const id of input.notifications) {
      if (own(store, id) !== undefined) store.remove('Notification', id);
    }
  },
});

export const notificationDeleteRead = defineOperation({
  name: 'notification.deleteRead',
  kind: 'mutation',
  domain: 'personal',
  summary: 'Delete every read notification',
  description: 'Deletes all your read notifications for good. Snoozed ones are left.',
  keywords: ['delete read', 'clear inbox', 'inbox'],
  input: z.object({}),
  output: z.object({ count: z.int().min(0) }),
  permission: (p) => p.any() && p.allTeamsKey('delete every read notification'),
  destructive: true,
  examples: [{}],
  optimistic: (store) => {
    for (const row of ownRows(store)) {
      const id = text(row, 'id');
      if (id !== undefined && stateOf(row, store.now) === 'read') store.remove('Notification', id);
    }
  },
});

export const notificationUpdateSettings = defineOperation({
  name: 'notification.updateSettings',
  kind: 'mutation',
  domain: 'personal',
  summary: 'Choose what notifies and emails you',
  description:
    'Turns kinds of notification on or off, for the inbox and for the email digest, and returns all settings. Only the given switches change.',
  keywords: ['notification settings', 'email digest', 'mute'],
  input: z.object({
    inbox: InboxSwitches.partial().optional(),
    email: EmailSwitches.partial().optional(),
  }),
  output: NotificationSettingsSchema,
  permission: (p) => p.any() && p.allTeamsKey('change notification settings'),
  destructive: false,
  examples: [{ inbox: { comments: false } }, { email: { enabled: false } }],
  optimistic: (store, input) => {
    const me = text(store.get('User', 'me'), 'id');
    if (me === undefined) return;
    const now = store.now.toISOString();
    const row = store.get('UserPreferences', me);
    const values = mergeNotificationSettings(row?.['values'], input);
    if (row === undefined) {
      store.insert('UserPreferences', { id: me, values, createdAt: now, updatedAt: now });
    } else {
      store.patch('UserPreferences', me, { values, updatedAt: now });
    }
  },
});
