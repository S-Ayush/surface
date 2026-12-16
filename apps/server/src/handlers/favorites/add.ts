// `favorite.add` (SPEC-021 §3.7, §6; PLAN-021 S6).
import { jitterFromId } from '@surface/domain';
import {
  FAVORITE_LIMIT,
  FAVORITE_LIMIT_MESSAGE,
  favoriteColumns,
  favoriteKeyBetween,
} from '@surface/domain/model';
import { favoriteAdd } from '@surface/operations';
import { uuidv7 } from '../../db/uuidv7.js';
import { handler } from '../../executor/context.js';
import { SurfaceError } from '../../executor/errors.js';
import { lockOwnerAndTarget, targetLockAccess } from '../personal/lock-target.js';
import { favoriteOwner, findFavorite, ownFavorites, resolveFavoriteTarget } from './access.js';

export default handler(favoriteAdd, async (ctx, input) => {
  const userId = favoriteOwner(ctx.actor);
  const { key, lock, notFound } = resolveFavoriteTarget(ctx, input.target);
  // The owner's lock comes first, so the cap and "already a favorite" are read under it.
  await lockOwnerAndTarget(targetLockAccess(ctx), { actor: ctx.actor, userId }, lock, notFound);
  const existing = await findFavorite(ctx, userId, key);
  if (existing !== undefined) return { favorite: { id: existing.id } };
  const rows = await ownFavorites(ctx, userId);
  if (rows.length >= FAVORITE_LIMIT) {
    throw new SurfaceError('INVALID_INPUT', FAVORITE_LIMIT_MESSAGE);
  }
  const id = input.id ?? uuidv7();
  await ctx.repo.insert('Favorite', {
    id,
    userId,
    ...favoriteColumns(key),
    sortOrder: favoriteKeyBetween(rows, undefined, {}, jitterFromId(id)),
  });
  return { favorite: { id } };
});
