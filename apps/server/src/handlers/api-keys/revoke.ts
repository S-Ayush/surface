// `apiKey.revoke` (SPEC-060 §3.2, §4.6 rule 6, §5.1, §6.1; PLAN-060 S3b): one `UPDATE … WHERE
// revoked_at IS NULL RETURNING`. It takes no user lock. Only the call that changes a row records
// the event and the audit line: a second revoke (or the loser of two at once, E8) finds the key
// already revoked, changes nothing and records nothing. The executor resolved the key (`ApiKeyRef`:
// the actor's own, or any key for an Admin) and checked the owner-or-Admin permission.
import { apiKeyRevoke } from '@surface/operations';
import { eq } from 'drizzle-orm';
import { apiKeyLine } from '../../auth/audit.js';
import { apiKeys } from '../../db/schema/index.js';
import { handler } from '../../executor/context.js';
import { refNotFound } from '../../executor/refs/sources.js';
import { visibleTeamIds } from '../invites/shared.js';
import { resolved } from '../teams/shared.js';
import { actorUserId } from '../users/self.js';
import { revokeOneApiKey } from './store.js';
import { apiKeyOutput, auditedKey } from './shared.js';

export default handler(apiKeyRevoke, async (ctx, input) => {
  const actorId = actorUserId(ctx);
  const ref = resolved(ctx.refs['key'], 'key');
  const revoked = await revokeOneApiKey(ctx.tx, ref.id, { at: ctx.now(), revokedById: actorId });
  if (revoked !== undefined) {
    const audited = auditedKey(revoked);
    ctx.emit({
      type: 'api_key.revoked',
      subject: { type: 'api_key', id: revoked.id },
      data: {
        userId: revoked.userId,
        permissions: audited.permissions === null ? 'full' : audited.permissions,
        allowDestructive: revoked.allowDestructive,
      },
    });
    const line = apiKeyLine('api_key.revoked', audited, actorId);
    ctx.audit(line.event, line.fields, line.message);
  }
  const row =
    revoked ?? (await ctx.tx.select().from(apiKeys).where(eq(apiKeys.id, ref.id)).limit(1))[0];
  // Rows are never deleted, so a key that resolved a moment ago is still there.
  if (row === undefined) throw refNotFound('ApiKeyRef', input.key, ['key']);
  const visible = await visibleTeamIds(ctx, row.teamIds ?? []);
  return apiKeyOutput(row, visible);
});
