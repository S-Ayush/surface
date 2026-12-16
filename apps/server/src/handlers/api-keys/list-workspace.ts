// `apiKey.listWorkspace` (SPEC-060 §3.3, §6.1): every active key in the workspace, with its owner.
// The executor checked `p.admin()`. An Admin may see that a key exists but not which private teams
// it reaches: `teamIds` holds only the teams **the caller** can see (§5.1, §5.5 item 3).
import { apiKeyListWorkspace } from '@surface/operations';
import { eq, isNull } from 'drizzle-orm';
import { apiKeys, users } from '../../db/schema/index.js';
import { handler } from '../../executor/context.js';
import { visibleTeamIds } from '../invites/shared.js';
import { apiKeyOutput, teamIdsOf, workspaceApiKeyPage } from './shared.js';

export default handler(apiKeyListWorkspace, async (ctx, input) => {
  const found = await ctx.tx
    .select({ key: apiKeys, ownerName: users.name })
    .from(apiKeys)
    .innerJoin(users, eq(apiKeys.userId, users.id))
    .where(isNull(apiKeys.revokedAt));
  const visible = await visibleTeamIds(ctx, teamIdsOf(found.map((f) => f.key)));
  return workspaceApiKeyPage(
    found.map(({ key, ownerName }) => ({
      row: key,
      node: {
        ...apiKeyOutput(key, visible),
        owner: { id: key.userId, name: ownerName },
      },
    })),
    input,
    { now: ctx.now(), me: ctx.actor.userId ?? null },
  );
});
