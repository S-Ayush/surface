/**
 * The `Subscription` and `Notification` models (SPEC-040 §4.1; PLAN-040 S1). Both are synced only
 * in their owner's `user:<id>` group, so they are user-scoped and declare no `groups` and no refs,
 * like `Recent`: a row holds ids only, never a title, a name or comment text.
 */
import { NOTIFICATION_TYPES } from '../notification.js';
import { SUBSCRIPTION_REASONS } from '../subscription.js';
import { defineModel } from './define-model.js';
import { bool, enumOf, int, json, str, timestamp, uuid } from './fields.js';

export const Subscription = defineModel('Subscription', {
  load: 'eager',
  fields: {
    userId: uuid(),
    issueId: uuid(),
    reason: enumOf(SUBSCRIPTION_REASONS),
    /** False: the user unsubscribed. */
    active: bool(),
    createdAt: timestamp(),
    updatedAt: timestamp(),
  },
  indexes: ['userId', 'issueId'],
});

export const Notification = defineModel('Notification', {
  load: 'eager',
  fields: {
    userId: uuid(),
    /** `issue:<id>`, `project:<id>` or `document:<id>`: one row per user and record. */
    groupKey: str(),
    /** Exactly one of the three is set. */
    issueId: uuid().nullable(),
    projectId: uuid().nullable(),
    documentId: uuid().nullable(),
    /** The newest entry's type, actor and comment. */
    type: enumOf(NOTIFICATION_TYPES),
    actorId: uuid().nullable(),
    commentId: uuid().nullable(),
    /** `NotificationEntry[]`, oldest first. */
    entries: json(),
    eventCount: int(),
    lastEventAt: timestamp(),
    readAt: timestamp().nullable(),
    snoozedUntil: timestamp().nullable(),
    createdAt: timestamp(),
    updatedAt: timestamp(),
  },
  indexes: ['userId', 'issueId', 'projectId', 'documentId'],
});
