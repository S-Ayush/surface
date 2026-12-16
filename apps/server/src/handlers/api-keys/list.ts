// `apiKey.list` (SPEC-060 §6.1): the actor's own active keys, newest first. Read whole and paged
// in memory (shared.ts). Each key shows only the teams the actor can see (SPEC-060 §5.1).
import { apiKeyList } from '@surface/operations';
import { and, eq, isNull } from 'drizzle-orm';
import { apiKeys } from '../../db/schema/index.js';
import { handler } from '../../executor/context.js';
import { visibleTeamIds } from '../invites/shared.js';
import { actorUserId } from '../users/self.js';
import { apiKeyOutput, apiKeyPage, teamIdsOf } from './shared.js';

export default handler(apiKeyList, async (ctx, input) => {
  const userId = actorUserId(ctx);
  const rows = await ctx.tx
    .select()
    .from(apiKeys)
    .where(and(eq(apiKeys.userId, userId), isNull(apiKeys.revokedAt)));
  const visible = await visibleTeamIds(ctx, teamIdsOf(rows));
  return apiKeyPage(
    rows.map((row) => ({ row, node: apiKeyOutput(row, visible) })),
    input,
    { now: ctx.now(), me: userId },
  );
});
