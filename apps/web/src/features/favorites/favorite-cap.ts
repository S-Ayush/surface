// The 101st favorite (SPEC-021 §3.7 items 8 and 9): when some of the 100 can no longer be opened,
// the refusal says how many and offers to remove them.
import { Favorite } from '@surface/domain/model';
import { favoriteRemove } from '@surface/operations';
import type { SyncStore } from '@surface/sync-client';
import { toast } from '@surface/ui';
import { favoriteItems } from './favorite-items.js';
import { issueSummaries } from './favorite-source.js';

export function hiddenFavorites(pool: SyncStore['pool'], me: string): string[] {
  const shown = new Set(favoriteItems(pool, me, issueSummaries()).map((item) => item.id));
  const summaries = issueSummaries();
  return (
    pool
      .all(Favorite)
      // Until the server has answered, an issue that isn't held may well still open.
      .filter(
        (row) =>
          row.userId === me && !shown.has(row.id) && (row.target !== 'issue' || summaries !== null),
      )
      .map((row) => row.id)
  );
}

/** Shows why an add was refused. */
export function favoriteRefused(store: SyncStore, me: string | undefined, message: string): void {
  const hidden = me === undefined ? [] : hiddenFavorites(store.pool, me);
  if (hidden.length === 0 || !message.includes('100 favorites')) {
    toast({ message });
    return;
  }
  const count = hidden.length;
  toast({
    message: `You have 100 favorites. ${String(count)} of them can no longer be opened.`,
    action: {
      label: 'Remove those',
      onAction: () => {
        for (const favorite of hidden) {
          store.dispatch(favoriteRemove, { favorite }).then(undefined, () => {
            toast({ tone: 'danger', message: 'A favorite could not be removed. Try again.' });
          });
        }
        toast({
          message: `Removed ${String(count)} ${count === 1 ? 'favorite' : 'favorites'} you could no longer open.`,
        });
      },
    },
  });
}
