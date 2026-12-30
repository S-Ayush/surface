/**
 * `notification.sendDigest` (SPEC-040 §6.1; PLAN-040 S8). One transaction per user: the user's
 * `notification_email_state` row is locked, so two servers can't both send, and the email is queued
 * on the same transaction that records the time, so a crash leaves neither or both. What the person
 * can see is read here to decide what is due, and again by the worker when the email is sent.
 */
import { NOTIFICATION_ROW_LIMIT } from '@surface/domain';
import { notificationSendDigest } from '@surface/operations';
import { and, eq, isNull } from 'drizzle-orm';
import { notificationEmailState, notifications } from '../../db/schema/index.js';
import { handler } from '../../executor/context.js';
import { arrivedSince, digestRecipient, effectiveAt, visibleSubjects } from './digest-content.js';
import { awake } from './shared.js';

const MINUTE = 60_000;
/** A digest is due once the oldest row is this old, or an Urgent one is this old (§6.1). */
const DUE_AFTER = 60 * MINUTE;
const URGENT_DUE_AFTER = 5 * MINUTE;

export default handler(notificationSendDigest, async (ctx, input) => {
  const { tx } = ctx;
  const nothing = { notifications: 0 };
  const now = ctx.now();
  const recipient = await digestRecipient(tx, input.user);
  if (recipient === undefined) return nothing;

  // The first run only starts the clock: nothing already there is emailed (§6.1 step 1).
  const started = await tx
    .insert(notificationEmailState)
    .values({ userId: input.user, lastDigestAt: now })
    .onConflictDoNothing()
    .returning({ userId: notificationEmailState.userId });
  if (started.length > 0) return nothing;
  const [state] = await tx
    .select({ lastDigestAt: notificationEmailState.lastDigestAt })
    .from(notificationEmailState)
    .where(eq(notificationEmailState.userId, input.user))
    .for('update');
  if (state === undefined) return nothing;
  const since = state.lastDigestAt;

  // Unread and awake, with a newest entry the person wants by email.
  const unread = (
    await tx
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, input.user), isNull(notifications.readAt), awake(now)))
  ).flatMap((row) => {
    const entry = row.entries.at(-1);
    return entry !== undefined && recipient.wants(entry)
      ? [{ row, entry, effective: effectiveAt(row, now) }]
      : [];
  });
  const late = await arrivedSince(
    tx,
    unread.filter((one) => one.effective <= since.getTime()),
    since,
    now,
  );
  const fresh = unread.filter((one) => one.effective > since.getTime() || late.has(one.row.id));
  if (fresh.length === 0) return nothing;
  const subjects = await visibleSubjects(
    tx,
    input.user,
    fresh.map((one) => one.row),
  );
  const eligible = fresh.flatMap((one) => {
    const subject = subjects.get(one.row.issueId ?? one.row.projectId ?? '');
    return subject === undefined ? [] : [{ ...one, subject }];
  });

  // A row's age counts from its first event no digest has seen, so one that keeps getting events
  // is not put off for ever.
  const age = ({ row, entry, effective }: (typeof eligible)[number]): number => {
    const after = Math.max(since.getTime(), recipient.onSince(entry));
    const waiting = row.entries.map((one) => Date.parse(one.at)).filter((at) => at > after);
    return now.getTime() - Math.min(effective, ...waiting);
  };
  const due = eligible.some(
    (one) => age(one) >= DUE_AFTER || (one.subject.urgent && age(one) >= URGENT_DUE_AFTER),
  );
  if (!due) return nothing;

  if (ctx.publicUrl === undefined) throw new Error('notification.sendDigest needs SURFACE_URL');
  const link = (path: string) => new URL(path, ctx.publicUrl).toString();
  const queued = await ctx.enqueueEmail({
    template: 'digest',
    userId: input.user,
    queuedAt: now.toISOString(),
    attempt: 0,
    link: link('/inbox'),
    settingsLink: link('/settings/account/notifications'),
    rows: [...eligible]
      .sort((a, b) => b.effective - a.effective)
      .slice(0, NOTIFICATION_ROW_LIMIT)
      .map((one) => ({ id: one.row.id, at: one.entry.at })),
  });
  // No SMTP: nothing was queued, so nothing is marked as sent.
  if (!queued) return nothing;
  // A server with a clock behind must not send these rows again.
  const covered = Math.max(now.getTime(), ...eligible.map((one) => one.effective));
  await tx
    .update(notificationEmailState)
    .set({ lastDigestAt: new Date(covered) })
    .where(eq(notificationEmailState.userId, input.user));
  return { notifications: eligible.length };
});
