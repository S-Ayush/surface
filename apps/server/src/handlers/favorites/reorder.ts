// `favorite.reorder` (SPEC-021 §5.2, §6; PLAN-021 S6).
import { jitterFromId, keyTeamLimit } from '@surface/domain';
import { favoriteKeyBetween } from '@surface/domain/model';
import { favoriteReorder } from '@surface/operations';
import { handler } from '../../executor/context.js';
import { refNotFound } from '../../executor/refs/sources.js';
import { targetLockAccess } from '../personal/lock-target.js';
import { resolved } from '../teams/shared.js';
import { favoriteOwner, favoriteSummaries, ownFavorites } from './access.js';

export default handler(favoriteReorder, async (ctx, input) => {
  const userId = favoriteOwner(ctx.actor);
  await targetLockAccess(ctx).lockOwner(userId);
  const rows = await ownFavorites(ctx, userId);
  const named = (field: 'favorite' | 'after' | 'before') => {
    const sent = input[field];
    if (sent === null || sent === undefined) return null;
    const id = resolved(ctx.refs[field], field).id;
    // Read again under the lock: it may have been removed since it was resolved.
    const row = rows.find((r) => r.id === id);
    if (row === undefined) throw refNotFound('FavoriteRef', sent, [field]);
    return { row, sent, field };
  };
  const moved = named('favorite');
  if (moved === null) throw new Error('favorite.reorder resolved no favorite');
  const after = named('after');
  const before = named('before');
  if (keyTeamLimit(ctx.actor) !== null) {
    const all = [moved, after, before].filter((n) => n !== null);
    const visible = await favoriteSummaries(
      ctx,
      all.map((n) => n.row),
    );
    for (const n of all) {
      if (!visible.has(n.row.id)) throw refNotFound('FavoriteRef', n.sent, [n.field]);
    }
  }
  const sortOrder = favoriteKeyBetween(
    rows,
    moved.row.id,
    { after: after?.row.id, before: before?.row.id },
    jitterFromId(moved.row.id),
  );
  await ctx.repo.update('Favorite', moved.row.id, { sortOrder });
  return {};
});
