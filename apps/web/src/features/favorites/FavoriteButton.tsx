// The star in a page header (SPEC-021 §3.7; PLAN-021 S19): adds what the page shows to the user's
// favorites, or removes it.
import { uuidv7, type BuiltInTab } from '@surface/domain';
import { Favorite } from '@surface/domain/model';
import { favoriteAdd, favoriteRemove } from '@surface/operations';
import { IconButton, Tooltip, toast } from '@surface/ui';
import { Star } from 'lucide-react';
import type { SyncStore } from '@surface/sync-client';
import { useCallback } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { targetedIds, targetsAnother } from '../context-menu/command-target.js';
import { useCommand } from '../../shortcuts/ShortcutProvider.js';
import { favoriteAdded, favoriteRefused } from './favorite-cap.js';

export type FavoritePageTarget =
  | { readonly view: string }
  | { readonly label: string }
  | { readonly user: string }
  | { readonly issue: string }
  | { readonly team: string; readonly cycle?: undefined }
  | { readonly project: string }
  /** A cycle: its team's key and the cycle's id. */
  | { readonly team: string; readonly cycle: string }
  | { readonly teamView: { readonly team: string; readonly tab: BuiltInTab } };

/**
 * `Alt+F` on the focused row of an issue list or board, and the same command for a right-clicked
 * row (`issueId` is the focused one): the command alone, without a star.
 */
export function IssueFavoriteCommand({ issueId }: { issueId: string | undefined }) {
  const app = useApp();
  const favoriteIdOf = (id: string) =>
    app.readyStore?.pool
      .all(Favorite)
      .find((f) => f.userId === app.session?.userId && f.target === 'issue' && f.issueId === id)
      ?.id ?? null;
  const target = () => targetedIds('issue')?.[0] ?? issueId;
  useCommand(
    'issue:favorite',
    () => {
      const id = target();
      const store = app.readyStore;
      if (id !== undefined && store !== null)
        toggleFavorite(store, app.session?.userId, favoriteIdOf(id), { issue: id });
    },
    { when: () => target() !== undefined && app.readyStore !== null },
  );
  return null;
}

/** Adds `target` to the favorites, or removes the favorite `id`. */
function toggleFavorite(
  store: SyncStore | null,
  me: string | undefined,
  id: string | null,
  target: FavoritePageTarget,
): void {
  const failed = () => {
    toast({ tone: 'danger', message: 'Your favorites could not be changed. Try again.' });
  };
  if (store === null) {
    failed();
    return;
  }
  try {
    if (id === null) {
      const added = uuidv7();
      store.dispatch(favoriteAdd, { id: added, target }).then(undefined, failed);
      favoriteAdded(store.pool, me, added);
    } else store.dispatch(favoriteRemove, { favorite: id }).then(undefined, failed);
  } catch (error) {
    // The cap is refused before anything is sent, with the server's own message.
    if (error instanceof Error) favoriteRefused(store, me, error.message);
    else failed();
  }
}

export function useFavorite(target: FavoritePageTarget) {
  // The app's store, not the provider's: the sidebar is outside the sync provider.
  const app = useApp();
  const viewId = 'view' in target ? target.view : null;
  const labelId = 'label' in target ? target.label : null;
  const userId = 'user' in target ? target.user : null;
  const issueId = 'issue' in target ? target.issue : null;
  const projectId = 'project' in target ? target.project : null;
  const cycleId = 'cycle' in target && target.cycle !== undefined ? target.cycle : null;
  const wholeTeamId = 'team' in target && cycleId === null ? target.team : null;
  const teamId = 'teamView' in target ? target.teamView.team : null;
  const tab = 'teamView' in target ? target.teamView.tab : null;
  const id = useObserved(
    useCallback((): string | null => {
      const me = app.session?.userId;
      const row = app.readyStore?.pool
        .all(Favorite)
        .find(
          (favorite) =>
            favorite.userId === me &&
            (viewId !== null
              ? favorite.target === 'view' && favorite.viewId === viewId
              : labelId !== null
                ? favorite.target === 'label' && favorite.labelId === labelId
                : userId !== null
                  ? favorite.target === 'user' && favorite.targetUserId === userId
                  : issueId !== null
                    ? favorite.target === 'issue' && favorite.issueId === issueId
                    : projectId !== null
                      ? favorite.target === 'project' && favorite.projectId === projectId
                      : cycleId !== null
                        ? favorite.target === 'cycle' && favorite.cycleId === cycleId
                        : wholeTeamId !== null
                          ? favorite.target === 'team' && favorite.teamId === wholeTeamId
                          : favorite.target === 'teamView' &&
                            favorite.teamId === teamId &&
                            favorite.tab === tab),
        );
      return row?.id ?? null;
    }, [app, viewId, labelId, userId, issueId, projectId, cycleId, wholeTeamId, teamId, tab]),
  );
  const toggle = () => {
    toggleFavorite(app.readyStore, app.session?.userId, id, target);
  };
  return { id, toggle };
}

export function FavoriteButton({ target }: { target: FavoritePageTarget }) {
  const { id, toggle } = useFavorite(target);
  // `Alt+F` and Mod+K act on one issue, so no other kind of star registers the command; another
  // issue's row menu is answered by its list.
  useCommand('issue:favorite', toggle, {
    when: () => 'issue' in target && !targetsAnother('issue', target.issue),
  });
  const label = id === null ? 'Add to favorites' : 'Remove favorite';
  return (
    <Tooltip content={label}>
      <IconButton
        size="sm"
        icon={<Star fill={id === null ? 'none' : 'currentColor'} />}
        aria-label={label}
        onClick={toggle}
      />
    </Tooltip>
  );
}
