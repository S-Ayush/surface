// `favorite.list` (SPEC-021 §5.2, §6; PLAN-021 S6). A user has at most 100 favorites, so the
// visible ones are computed whole and paged in memory: a hidden one takes no place in a page.
import { favoriteList } from '@surface/operations';
import { handler } from '../../executor/context.js';
import { SurfaceError } from '../../executor/errors.js';
import { favoriteOwner, favoriteSummaries, ownFavorites } from './access.js';

function invalid(field: string, message: string): SurfaceError {
  return new SurfaceError('INVALID_INPUT', message, { issues: [{ path: [field], message }] });
}

export default handler(favoriteList, async (ctx, input) => {
  if (input.filter !== undefined) {
    throw invalid('filter', 'Favorites can’t be filtered. Remove filter: the list is short.');
  }
  if (input.orderBy !== undefined) {
    throw invalid('orderBy', 'Favorites are listed in your own order. Remove orderBy.');
  }
  const rows = await ownFavorites(ctx, favoriteOwner(ctx.actor));
  const summaries = await favoriteSummaries(ctx, rows);
  const visible = rows.filter((row) => summaries.has(row.id));
  let start = 0;
  if (input.cursor !== undefined) {
    // The cursor is the place of the last row sent, so it holds even if that row is gone now.
    const [sortOrder, id] = input.cursor.split('|');
    if (sortOrder === undefined || id === undefined) {
      throw invalid('cursor', 'That cursor isn’t valid. Use pageInfo.endCursor as returned.');
    }
    start = visible.findIndex(
      (row) => row.sortOrder > sortOrder || (row.sortOrder === sortOrder && row.id > id),
    );
    if (start < 0) start = visible.length;
  }
  const page = visible.slice(start, start + input.limit);
  const last = page.at(-1);
  return {
    nodes: page.map((row) => ({
      id: row.id,
      target: row.target,
      sortOrder: row.sortOrder,
      summary: summaries.get(row.id) ?? {},
    })),
    pageInfo: {
      hasNextPage: start + page.length < visible.length,
      endCursor: last === undefined ? null : `${last.sortOrder}|${last.id}`,
    },
  };
});
