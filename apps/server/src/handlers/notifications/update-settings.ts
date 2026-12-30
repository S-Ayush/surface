// `notification.updateSettings` (SPEC-040 §4.6): merged into the actor's `UserPreferences.values`.
import {
  mergeNotificationSettings,
  noteEmailTurnedOn,
  readNotificationSettings,
} from '@surface/domain';
import { notificationUpdateSettings } from '@surface/operations';
import { eq } from 'drizzle-orm';
import { users } from '../../db/schema/index.js';
import { handler } from '../../executor/context.js';
import { inboxOwner } from './shared.js';

export default handler(notificationUpdateSettings, async (ctx, input) => {
  const userId = inboxOwner(ctx);
  // As `user.updatePreferences`: read, merge and write under the user row, so two changes at once
  // don't each keep only their own field.
  await ctx.tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, userId))
    .for('no key update');
  const row = await ctx.query.get('UserPreferences', userId);
  // What was turned on now is emailed from now on, not the backlog (SPEC-040 §6.1).
  const values = noteEmailTurnedOn(
    row?.values,
    mergeNotificationSettings(row?.values, input),
    ctx.now().toISOString(),
  );
  if (row === undefined) {
    await ctx.repo.insert('UserPreferences', { id: userId, values });
  } else if (JSON.stringify(values) !== JSON.stringify(row.values)) {
    await ctx.repo.update('UserPreferences', userId, { values });
  }
  return readNotificationSettings(values);
});
