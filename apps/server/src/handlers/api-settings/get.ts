// `apiSettings.get` (SPEC-060 §6.1): anyone signed in, and a key that can read.
import { apiSettingsGet } from '@surface/operations';
import { handler } from '../../executor/context.js';
import { readApiSettings } from './store.js';

export default handler(apiSettingsGet, async (ctx) => readApiSettings(ctx.tx));
