import { keyTeamLimit, type ViewScope } from '@surface/domain';
import type { PreferenceKey } from '@surface/domain/model';
import { canonicalJson, viewSetDefaultDisplay } from '@surface/operations';
import { and, eq } from 'drizzle-orm';
import { customViews, teams, viewDefaults } from '../../db/schema/index.js';
import { uuidv7 } from '../../db/uuidv7.js';
import { handler, type HandlerContext } from '../../executor/context.js';
import { SurfaceError } from '../../executor/errors.js';
import { refNotFound } from '../../executor/refs/sources.js';
import { resolved, teamRef } from '../teams/shared.js';
import { preferenceAccess } from '../view-preferences/access.js';
import { hiddenSettingsOf, viewVisibleSql } from './access.js';
import {
  checkScope,
  KEY_HIDDEN_SETTINGS_MESSAGE,
  lockTeamsShared,
  teamStillVisible,
  VIEW_CHANGED_MESSAGE,
  viewVisibleNow,
} from './write.js';

/**
 * Removes the actor's own display for the target, after this call's locks. It takes **no** lock on
 * the actor's `users` row: `viewPreference.set` holds that row while it waits for the view row, so
 * asking for it while holding the view row `FOR UPDATE` would be a deadlock. `deleteWhere` accepts
 * a row that a concurrent `viewPreference.reset` removed first.
 */
async function clearOwnPreference(ctx: HandlerContext, key: PreferenceKey): Promise<void> {
  const userId = ctx.actor.userId;
  if (userId === undefined) return;
  const own = await preferenceAccess(ctx).find(userId, key);
  if (own !== undefined) await ctx.repo.deleteWhere('ViewPreference', 'id', [own.id]);
}

/**
 * `view.setDefaultDisplay` (SPEC-021 §6, §4.4; PLAN-021 S8).
 *
 * A view locks as `view.update` does: its team `FOR SHARE`, then the view row `FOR UPDATE`, read
 * again. A team tab takes the team row `FOR NO KEY UPDATE`, so two first saves of one tab can't
 * both insert: the second waits, then finds the committed row and updates it.
 */
export default handler(viewSetDefaultDisplay, async (ctx, input) => {
  const { target, display } = input;

  if (target.view !== undefined) {
    const ref = resolved(ctx.refs['target.view'], 'target.view');
    const refTeam = typeof ref['teamId'] === 'string' ? ref['teamId'] : null;
    const locks = await lockTeamsShared(ctx, [refTeam]);
    const [row] = await ctx.tx
      .select()
      .from(customViews)
      .where(and(eq(customViews.id, ref.id), viewVisibleSql(ctx.actor)))
      .for('update');
    if (row === undefined || !(await viewVisibleNow(ctx, row, locks))) {
      throw refNotFound('ViewRef', target.view, ['target', 'view']);
    }
    if (row.scope !== ref['scope'] || row.teamId !== refTeam) {
      throw new SurfaceError('CONFLICT', VIEW_CHANGED_MESSAGE);
    }
    if (keyTeamLimit(ctx.actor) !== null && (await hiddenSettingsOf(ctx, [row])).has(row.id)) {
      throw new SurfaceError('FORBIDDEN', KEY_HIDDEN_SETTINGS_MESSAGE);
    }
    const scope: ViewScope =
      row.scope === 'team' && row.teamId !== null
        ? { kind: 'team', teamId: row.teamId }
        : row.scope === 'personal'
          ? { kind: 'personal' }
          : { kind: 'workspace' };
    await checkScope(ctx, null, display, scope);
    if (canonicalJson(display) !== canonicalJson(row.display)) {
      await ctx.repo.update('CustomView', row.id, { display });
    }
    await clearOwnPreference(ctx, { target: 'view', viewId: row.id });
    return { display };
  }

  const tab = target.tab;
  if (target.team === undefined || tab === undefined) {
    throw new Error('A default display target named nothing');
  }
  const ref = teamRef(ctx.refs['target.team']);
  const [locked] = await ctx.tx
    .select({ id: teams.id, key: teams.key, private: teams.private })
    .from(teams)
    .where(eq(teams.id, ref.id))
    .for('no key update');
  if (!(await teamStillVisible(ctx, locked))) {
    throw refNotFound('TeamRef', target.team, ['target', 'team']);
  }
  await checkScope(ctx, null, display, { kind: 'team', teamId: ref.id });

  const userId = ctx.actor.userId;
  if (userId === undefined) throw new Error('view.setDefaultDisplay needs a user or an owned key');
  const [existing] = await ctx.tx
    .select({ id: viewDefaults.id, display: viewDefaults.display })
    .from(viewDefaults)
    .where(and(eq(viewDefaults.teamId, ref.id), eq(viewDefaults.tab, tab)));
  if (existing === undefined) {
    await ctx.repo.insert('ViewDefault', {
      id: uuidv7(),
      teamId: ref.id,
      tab,
      display,
      updatedById: userId,
    });
  } else if (canonicalJson(display) !== canonicalJson(existing.display)) {
    await ctx.repo.update('ViewDefault', existing.id, { display, updatedById: userId });
  }
  await clearOwnPreference(ctx, { target: 'team', teamId: ref.id, tab });
  return { display };
});
