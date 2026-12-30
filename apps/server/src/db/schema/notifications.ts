/**
 * Subscriptions and notifications (SPEC-040 §4.1; PLAN-040 S1). The first two are synced, written
 * only through `sync/repo.ts`, and each row is in its owner's `user:<id>` group only.
 * `notification_email_state` is server-only.
 *
 * No foreign key to the issue, project or document, as `recents`: their purges delete the rows
 * through the repo.
 */
import {
  NOTIFICATION_TYPES,
  SUBSCRIPTION_REASONS,
  type NotificationEntry,
  type NotificationType,
  type SubscriptionReason,
} from '@surface/domain';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { instant, oneOf, syncGroups, users } from './workspace.js';

export const subscriptions = pgTable(
  'subscriptions',
  {
    /** `subscriptionId(issueId, userId)`. */
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    issueId: uuid().notNull(),
    reason: text().$type<SubscriptionReason>().notNull(),
    active: boolean().notNull(),
    syncGroups: syncGroups(),
    createdAt: instant().notNull().defaultNow(),
    updatedAt: instant().notNull().defaultNow(),
  },
  (t) => [
    check('subscriptions_reason_check', oneOf(t.reason, SUBSCRIPTION_REASONS)),
    uniqueIndex('subscriptions_user_issue_idx').on(t.userId, t.issueId),
    index('subscriptions_issue_id_idx').on(t.issueId),
    index('subscriptions_sync_groups_idx').using('gin', t.syncGroups),
  ],
);

export const notifications = pgTable(
  'notifications',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    groupKey: text().notNull(),
    issueId: uuid(),
    projectId: uuid(),
    documentId: uuid(),
    type: text().$type<NotificationType>().notNull(),
    actorId: uuid(),
    commentId: uuid(),
    entries: jsonb().$type<NotificationEntry[]>().notNull(),
    eventCount: integer().notNull(),
    lastEventAt: instant().notNull(),
    readAt: instant(),
    snoozedUntil: instant(),
    syncGroups: syncGroups(),
    createdAt: instant().notNull().defaultNow(),
    updatedAt: instant().notNull().defaultNow(),
  },
  (t) => [
    check('notifications_type_check', oneOf(t.type, NOTIFICATION_TYPES)),
    check(
      'notifications_record_check',
      sql`num_nonnulls(${t.issueId}, ${t.projectId}, ${t.documentId}) = 1`,
    ),
    check('notifications_event_count_check', sql`${t.eventCount} >= 1`),
    uniqueIndex('notifications_user_group_idx').on(t.userId, t.groupKey),
    index('notifications_issue_id_idx')
      .on(t.issueId)
      .where(sql`${t.issueId} IS NOT NULL`),
    index('notifications_project_id_idx')
      .on(t.projectId)
      .where(sql`${t.projectId} IS NOT NULL`),
    index('notifications_document_id_idx')
      .on(t.documentId)
      .where(sql`${t.documentId} IS NOT NULL`),
    index('notifications_user_last_event_idx').on(t.userId, t.lastEventAt),
    index('notifications_sync_groups_idx').using('gin', t.syncGroups),
  ],
);

/** When each user's last digest was queued (§6.1). */
export const notificationEmailState = pgTable('notification_email_state', {
  userId: uuid()
    .primaryKey()
    .references(() => users.id, { onDelete: 'restrict' }),
  lastDigestAt: instant().notNull(),
});
