// `apiSettings.update` (SPEC-060 §3.3, §4.6 rule 5, §6.1; SPEC-061 §4.2; PLAN-060 S3b, PLAN-061 S2):
// Admins turn Member API keys on or off, and MCP on or off for the workspace. The settings row is
// locked `FOR UPDATE` first, so a Member's `apiKey.create` (which holds it `FOR SHARE`) and this
// change run one after the other: whichever commits first wins (E12). The workspace row is locked
// after it, only when MCP changes. Existing keys are never touched: they keep working until someone
// revokes them (Q3). A change that changes nothing writes and records nothing. `Workspace.mcpEnabled`
// is written through the repo layer, so it is logged and synced like any change. The
// `api_settings.updated` line is audit only, written after the commit, with the old and new value.
import { apiSettingsUpdate } from '@surface/operations';
import { eq } from 'drizzle-orm';
import { apiSettings } from '../../db/schema/index.js';
import { handler } from '../../executor/context.js';
import { actorUserId } from '../users/self.js';
import { readApiSettings, readWorkspaceMcp } from './store.js';

export default handler(apiSettingsUpdate, async (ctx, input) => {
  const actorId = actorUserId(ctx);
  const current = await readApiSettings(ctx.tx, { lock: true });
  const keys = input.memberKeysEnabled;
  const mcp = input.mcpEnabled;
  const changes: Record<string, { from: boolean; to: boolean }> = {};
  if (keys !== undefined && keys !== current.memberKeysEnabled) {
    changes['memberKeysEnabled'] = { from: current.memberKeysEnabled, to: keys };
  }
  if (mcp !== undefined && mcp !== current.mcpEnabled) {
    changes['mcpEnabled'] = { from: current.mcpEnabled, to: mcp };
  }
  if (Object.keys(changes).length === 0) return { ...current, mcpAvailable: ctx.mcpAvailable };

  if (keys !== undefined && keys !== current.memberKeysEnabled) {
    await ctx.tx
      .update(apiSettings)
      .set({ memberKeysEnabled: keys, updatedAt: ctx.now() })
      .where(eq(apiSettings.id, 1));
  }
  if (mcp !== undefined && mcp !== current.mcpEnabled) {
    const { id } = await readWorkspaceMcp(ctx.tx, { lock: true });
    await ctx.repo.update('Workspace', id, { mcpEnabled: mcp });
  }
  ctx.audit('api_settings.updated', { actorId, changes }, 'api settings changed');
  return {
    memberKeysEnabled: keys ?? current.memberKeysEnabled,
    mcpEnabled: mcp ?? current.mcpEnabled,
    mcpAvailable: ctx.mcpAvailable,
  };
});
