// `apiSettings.update` (SPEC-060 §3.3, §4.6 rule 5, §6.1; PLAN-060 S3b): Admins turn Member API
// keys on or off. The row is locked `FOR UPDATE` first, so a Member's `apiKey.create` (which holds
// it `FOR SHARE`) and this change run one after the other: whichever commits first wins (E12).
// Existing keys are never touched: they keep working until someone revokes them (Q3). A change
// that changes nothing writes and records nothing. The `api_settings.updated` line is audit only,
// written after the commit, with the old and new value. (PLAN-061 S2 adds the MCP switch, which
// locks the workspace row after this one.)
import { apiSettingsUpdate } from '@surface/operations';
import { eq } from 'drizzle-orm';
import { apiSettings } from '../../db/schema/index.js';
import { handler } from '../../executor/context.js';
import { actorUserId } from '../users/self.js';
import { readApiSettings } from './store.js';

export default handler(apiSettingsUpdate, async (ctx, input) => {
  const actorId = actorUserId(ctx);
  const current = await readApiSettings(ctx.tx, { lock: true });
  const next = input.memberKeysEnabled;
  if (next === undefined || next === current.memberKeysEnabled) return current;
  await ctx.tx
    .update(apiSettings)
    .set({ memberKeysEnabled: next, updatedAt: ctx.now() })
    .where(eq(apiSettings.id, 1));
  ctx.audit(
    'api_settings.updated',
    {
      actorId,
      changes: { memberKeysEnabled: { from: current.memberKeysEnabled, to: next } },
    },
    'api settings changed',
  );
  return { memberKeysEnabled: next };
});
