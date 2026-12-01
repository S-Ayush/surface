import { DEFAULT_VIEW_STATE, keyTeamLimit, type ViewScope } from '@surface/domain';
import { viewCreate } from '@surface/operations';
import { uuidv7 } from '../../db/uuidv7.js';
import { handler } from '../../executor/context.js';
import { refNotFound } from '../../executor/refs/sources.js';
import { teamRef } from '../teams/shared.js';
import { viewOutputs } from './access.js';
import { checkFilterShape, checkScope, lockTeamsShared, teamStillVisible } from './write.js';

/**
 * `view.create` (SPEC-021 §6, §3.4, §4.4; PLAN-021 S7a). The caller owns the view. Order: the
 * team row `FOR SHARE` (the new row points at it), the checks of the settings against what the
 * caller sees, then one insert through the repo, which records the sync groups. A key limited to
 * some teams gets the hidden marker for `filters` and `display` whatever they say, so a stored
 * answer (an idempotency replay) never holds settings.
 */
export default handler(viewCreate, async (ctx, input) => {
  const owner = ctx.actor.userId;
  if (owner === undefined) throw new Error('view.create needs a user or a key with an owner');

  let teamId: string | null = null;
  let scope: ViewScope;
  if (input.scope === 'workspace' || input.scope === 'personal') {
    scope = { kind: input.scope };
  } else {
    const ref = teamRef(ctx.refs['scope.team']);
    const locked = (await lockTeamsShared(ctx, [ref.id])).get(ref.id);
    // Deleted, or no longer visible to the caller (left the private team, a key's limit), since
    // the reference was resolved: the same answer as a team that never existed, with what the
    // caller sent. The membership read after the lock can't change before this call commits.
    if (locked === undefined || !(await teamStillVisible(ctx, locked))) {
      throw refNotFound('TeamRef', input.scope.team, ['scope', 'team']);
    }
    teamId = locked.id;
    scope = { kind: 'team', teamId };
  }

  const display = input.display ?? DEFAULT_VIEW_STATE;
  checkFilterShape(ctx, input.filters);
  await checkScope(ctx, input.filters, display, scope);

  const row = await ctx.repo.insert('CustomView', {
    id: input.id ?? uuidv7(),
    model: 'issue',
    name: input.name,
    description: input.description ?? '',
    icon: input.icon ?? null,
    color: input.color ?? null,
    scope: scope.kind,
    teamId,
    ownerId: owner,
    creatorId: owner,
    filters: input.filters,
    display,
  });
  const [output] = await viewOutputs(ctx, [row], { alwaysHide: keyTeamLimit(ctx.actor) !== null });
  if (output === undefined) throw new Error('view.create produced no output');
  return output;
});
