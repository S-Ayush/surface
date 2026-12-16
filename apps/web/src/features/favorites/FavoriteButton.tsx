// The star in a page header (SPEC-021 §3.7; PLAN-021 S19): adds what the page shows to the user's
// favorites, or removes it.
import { uuidv7, type BuiltInTab } from '@surface/domain';
import { Favorite } from '@surface/domain/model';
import { favoriteAdd, favoriteRemove } from '@surface/operations';
import { useSyncStore } from '@surface/sync-react';
import { IconButton, Tooltip, toast } from '@surface/ui';
import { Star } from 'lucide-react';
import { useCallback } from 'react';
import { useApp, useObserved } from '../../app/context.js';

export type FavoritePageTarget =
  | { readonly view: string }
  | { readonly teamView: { readonly team: string; readonly tab: BuiltInTab } };

export function FavoriteButton({ target }: { target: FavoritePageTarget }) {
  const app = useApp();
  const store = useSyncStore();
  const viewId = 'view' in target ? target.view : null;
  const teamId = 'view' in target ? null : target.teamView.team;
  const tab = 'view' in target ? null : target.teamView.tab;
  const id = useObserved(
    useCallback((): string | null => {
      const me = app.session?.userId;
      const row = app.readyStore?.pool
        .all(Favorite)
        .find(
          (favorite) =>
            favorite.userId === me &&
            (viewId === null
              ? favorite.target === 'teamView' && favorite.teamId === teamId && favorite.tab === tab
              : favorite.target === 'view' && favorite.viewId === viewId),
        );
      return row?.id ?? null;
    }, [app, viewId, teamId, tab]),
  );
  const toggle = () => {
    const failed = () => {
      toast({ tone: 'danger', message: 'Your favorites could not be changed. Try again.' });
    };
    try {
      const sent =
        id === null
          ? store.dispatch(favoriteAdd, { id: uuidv7(), target })
          : store.dispatch(favoriteRemove, { favorite: id });
      sent.then(undefined, failed);
    } catch (error) {
      // The cap is refused before anything is sent, with the server's own message.
      if (error instanceof Error) toast({ message: error.message });
      else failed();
    }
  };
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
