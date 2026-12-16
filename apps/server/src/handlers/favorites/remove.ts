// `favorite.remove` (SPEC-021 §5.2, §6, D21; PLAN-021 S6).
import { keyTeamLimit } from '@surface/domain';
import { favoriteRemove } from '@surface/operations';
import { handler } from '../../executor/context.js';
import { refNotFound } from '../../executor/refs/sources.js';
import { targetLockAccess } from '../personal/lock-target.js';
import {
  favoriteOwner,
  favoriteSummaries,
  findFavorite,
  ownFavorites,
  resolveFavoriteTarget,
} from './access.js';

export default handler(favoriteRemove, async (ctx, input) => {
  const userId = favoriteOwner(ctx.actor);
  // Serialises the owner's favorite writes; no target lock is needed to delete one's own row.
  await targetLockAccess(ctx).lockOwner(userId);
  if (input.target !== undefined) {
    const { key } = resolveFavoriteTarget(ctx, input.target);
    const row = await findFavorite(ctx, userId, key);
    if (row !== undefined) await ctx.repo.purge('Favorite', row.id);
    return {};
  }
  const ref = ctx.refs['favorite'];
  const row =
    ref === undefined || !('id' in ref)
      ? undefined
      : (await ownFavorites(ctx, userId)).find((r) => r.id === ref.id);
  if (keyTeamLimit(ctx.actor) !== null) {
    // A limited key reaches only favorites whose target it sees, and a missing one answers the
    // same, so the answer says nothing about a favorite of another team.
    if (row === undefined || !(await favoriteSummaries(ctx, [row])).has(row.id)) {
      throw refNotFound('FavoriteRef', input.favorite ?? '', ['favorite']);
    }
  }
  if (row !== undefined) await ctx.repo.purge('Favorite', row.id);
  return {};
});
