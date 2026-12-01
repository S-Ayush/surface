// `viewPreference.set` (SPEC-021 §4.3, §6; PLAN-021 S5): saves the actor's display for one target.
import { viewPreferenceSet } from '@surface/operations';
import { uuidv7 } from '../../db/uuidv7.js';
import { handler } from '../../executor/context.js';
import { preferenceAccess } from './access.js';
import { preferenceOwner, setPreference } from './core.js';
import { checkDisplay, loadScopeLookups } from './display-check.js';
import { resolveTarget } from './target.js';

export default handler(viewPreferenceSet, async (ctx, input) => {
  const userId = preferenceOwner(ctx.actor);
  const { key, lock, notFound } = resolveTarget(ctx.refs, input.target);
  await setPreference(preferenceAccess(ctx), ctx.repo, {
    actor: ctx.actor,
    userId,
    key,
    lock,
    notFound,
    display: input.display,
    newId: uuidv7(),
    // Item 1 only, never item 2 (SPEC-021 §4.4 item 5). Until S7a's loader exists this throws, so
    // nothing is saved (`display-check.ts`).
    checkDisplay: () => checkDisplay(loadScopeLookups, input.display),
  });
  // No answer carries a display (SPEC-021 §4.4 item 5): `{}`, for a new call and a replay alike.
  return {};
});
