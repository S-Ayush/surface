import { viewDelete, VIEW_DELETE_FORBIDDEN_MESSAGE } from '@surface/operations';
import { and, asc, eq } from 'drizzle-orm';
import { customViews, teams } from '../../db/schema/index.js';
import { handler } from '../../executor/context.js';
import { SurfaceError } from '../../executor/errors.js';
import { refNotFound } from '../../executor/refs/sources.js';
import { resolved } from '../teams/shared.js';
import { viewVisibleSql } from './access.js';
import { VIEW_CHANGED_MESSAGE, viewVisibleNow, type LockedTeam } from './write.js';

/**
 * `view.delete` (SPEC-021 §3.4 item 8, §4.5, §6; PLAN-021 S7b).
 *
 * Locks: the view's team `FOR KEY SHARE` (nothing is regrouped), then the view row `FOR UPDATE`,
 * the mode the favorite and preference target guard (`personal/lock-target.ts`) conflicts with: a
 * row added meanwhile either commits first, and is deleted here, or waits and finds the view gone.
 * The row is read again under the lock, and owner-or-Admin is decided on that row.
 */
export default handler(viewDelete, async (ctx, input) => {
  const ref = resolved(ctx.refs['view'], 'view');
  const refTeam = typeof ref['teamId'] === 'string' ? ref['teamId'] : null;
  const locks = new Map<string, LockedTeam>();
  if (refTeam !== null) {
    const rows = await ctx.tx
      .select({ id: teams.id, key: teams.key, private: teams.private })
      .from(teams)
      .where(eq(teams.id, refTeam))
      .orderBy(asc(teams.id))
      .for('key share');
    for (const row of rows) locks.set(row.id, row);
  }
  const [row] = await ctx.tx
    .select()
    .from(customViews)
    .where(and(eq(customViews.id, ref.id), viewVisibleSql(ctx.actor)))
    .for('update');
  if (row === undefined || !(await viewVisibleNow(ctx, row, locks))) {
    throw refNotFound('ViewRef', input.view, ['view']);
  }
  if (row.scope !== ref['scope'] || row.teamId !== refTeam) {
    throw new SurfaceError('CONFLICT', VIEW_CHANGED_MESSAGE);
  }
  const { actor } = ctx;
  const owns = actor.userId !== undefined && actor.userId === row.ownerId;
  if (actor.kind !== 'system' && !owns && (row.scope === 'personal' || actor.role !== 'admin')) {
    throw new SurfaceError('FORBIDDEN', VIEW_DELETE_FORBIDDEN_MESSAGE);
  }
  // Every user's rows of the view, each `D` only in its owner's group.
  await ctx.repo.deleteWhere('Favorite', 'viewId', [row.id]);
  await ctx.repo.deleteWhere('ViewPreference', 'viewId', [row.id]);
  await ctx.repo.purge('CustomView', row.id);
  return { id: row.id };
});
