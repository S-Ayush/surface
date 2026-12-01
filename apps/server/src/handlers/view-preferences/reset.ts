// `viewPreference.reset` (SPEC-021 §3.6, §6; PLAN-021 S5): deletes the actor's display for a target.
import { viewPreferenceReset } from '@surface/operations';
import { handler } from '../../executor/context.js';
import { preferenceAccess } from './access.js';
import { preferenceOwner, resetPreference } from './core.js';
import { resolveTarget } from './target.js';

export default handler(viewPreferenceReset, async (ctx, input) => {
  const userId = preferenceOwner(ctx.actor);
  // The executor resolved the target for the actor: an unknown, deleted or hidden one never gets
  // here, and answered exactly as `viewPreference.set` does. A missing row then succeeds.
  const { key } = resolveTarget(ctx.refs, input.target);
  await resetPreference(preferenceAccess(ctx), ctx.repo, userId, key);
  return {};
});
