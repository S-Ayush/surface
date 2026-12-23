// `apiSettings.get` (SPEC-060 §6.1): anyone signed in, and a key that can read. `mcpAvailable` is
// `MCP_ENABLED`: when it is false the workspace switch has no effect (SPEC-061 §4.2).
import { apiSettingsGet } from '@surface/operations';
import { handler } from '../../executor/context.js';
import { readApiSettings } from './store.js';

export default handler(apiSettingsGet, async (ctx) => ({
  ...(await readApiSettings(ctx.tx)),
  mcpAvailable: ctx.mcpAvailable,
}));
