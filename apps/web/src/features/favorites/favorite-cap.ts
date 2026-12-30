// The 101st favorite (SPEC-021 §3.7 items 8 and 9): when some of the 100 can no longer be opened,
// the refusal says how many and offers to remove them.
import { Favorite, Issue } from '@surface/domain/model';
import { favoriteRemove } from '@surface/operations';
import type { SyncStore } from '@surface/sync-client';
import { toast } from '@surface/ui';
import { favoriteItems } from './favorite-items.js';
import { issueSummaries, leftOut, refreshSummaries } from './favorite-source.js';

const notHeld = (pool: SyncStore['pool'], row: { target: string; issueId: string | null }) =>
  row.target === 'issue' && row.issueId !== null && pool.get(Issue, row.issueId) === undefined;

/** The favorites that certainly can't be opened: never one the viewer might still open. */
export function hiddenFavorites(pool: SyncStore['pool'], me: string): string[] {
  const shown = new Set(favoriteItems(pool, me, issueSummaries()).map((item) => item.id));
  return pool
    .all(Favorite)
    .filter((row) => {
      if (row.userId !== me || shown.has(row.id)) return false;
      if (row.target !== 'issue' || row.issueId === null) return true;
      const issue = pool.get(Issue, row.issueId);
      // Not held: only the server's answer says so, and only while it can be asked.
      if (issue === undefined) return navigator.onLine !== false && leftOut(row.id);
      // A held issue still waiting for its number opens fine.
      return issue.archivedAt !== null || issue.deletedAt !== null;
    })
    .map((row) => row.id);
}

async function removeHidden(store: SyncStore, me: string, offered: readonly string[]) {
  // The answer may be old: ask again before removing an issue the replica doesn't hold.
  const unheld = store.pool
    .all(Favorite)
    .filter((row) => offered.includes(row.id) && notHeld(store.pool, row))
    .map((row) => row.id);
  if (unheld.length > 0) await refreshSummaries(unheld);
  const still = hiddenFavorites(store.pool, me).filter((id) => offered.includes(id));
  for (const favorite of still) {
    store.dispatch(favoriteRemove, { favorite }).then(undefined, () => {
      toast({ tone: 'danger', message: 'A favorite could not be removed. Try again.' });
    });
  }
  const count = still.length;
  if (count > 0) {
    toast({
      message: `Removed ${String(count)} ${count === 1 ? 'favorite' : 'favorites'} you could no longer open.`,
    });
  }
}

/** Shows why an add was refused. */
export function favoriteRefused(store: SyncStore, me: string | undefined, message: string): void {
  const hidden = me === undefined ? [] : hiddenFavorites(store.pool, me);
  if (me === undefined || hidden.length === 0 || !message.includes('100 favorites')) {
    toast({ message });
    return;
  }
  toast({
    message: `You have 100 favorites. ${String(hidden.length)} of them can no longer be opened.`,
    action: {
      label: 'Remove those',
      onAction: () => {
        void removeHidden(store, me, hidden);
      },
    },
  });
}

/** "Added ENG-42 to favorites." (§3.7 item 2). Call it once the add is on its way. */
export function favoriteAdded(pool: SyncStore['pool'], me: string | undefined, id: string): void {
  const item =
    me === undefined
      ? undefined
      : favoriteItems(pool, me, issueSummaries()).find((favorite) => favorite.id === id);
  const name = item?.kind === 'issue' ? item.name.split(' ')[0] : item?.name;
  toast({ message: name === undefined ? 'Added to favorites.' : `Added ${name} to favorites.` });
}
