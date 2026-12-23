// The sidebar's Favorites (SPEC-021 §3.7; PLAN-021 S19), in the user's order, read from the
// replica. Hidden with none. A favorite whose target isn't in the replica is not drawn.
import { favoriteItems, type FavoriteItem } from './favorite-items.js';
import { FavoriteRow } from './FavoriteRow.js';
import { favoriteRemove } from '@surface/operations';
import { IconButton, ViewIcon, toast } from '@surface/ui';
import { Link } from '@tanstack/react-router';
import { ChevronRight, CircleDot, Layers, RefreshCw, Tag, UserRound, Users, X } from 'lucide-react';
import { useCallback, useMemo } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { useShell } from '../../shell/ShellContext.js';
import styles from '../../shell/Shell.module.css';

export function FavoritesSection() {
  const app = useApp();
  const stored = useObserved(
    useCallback((): string => {
      const store = app.readyStore;
      const me = app.session?.userId;
      if (store === null || me === undefined) return '[]';
      return JSON.stringify(favoriteItems(store.pool, me));
    }, [app]),
  );
  const items = useMemo(() => JSON.parse(stored) as FavoriteItem[], [stored]);
  if (items.length === 0) return null;
  return <FavoriteList items={items} />;
}

function FavoriteList({ items }: { items: readonly FavoriteItem[] }) {
  // The sidebar renders outside the sync provider, so read the store from the app (null until ready).
  const app = useApp();
  const shell = useShell();
  const open = useObserved(useCallback(() => shell.favoritesExpanded, [shell]));
  const remove = (id: string) => {
    const failed = () => {
      toast({ tone: 'danger', message: 'The favorite could not be removed. Try again.' });
    };
    const store = app.readyStore;
    if (store === null) {
      failed();
      return;
    }
    try {
      store.dispatch(favoriteRemove, { favorite: id }).then(undefined, failed);
    } catch {
      failed();
    }
  };
  return (
    <>
      <div className={styles.sectionRow}>
        <h2 className={styles.section} id="sidebar-favorites">
          Favorites
        </h2>
        <button
          type="button"
          className={styles.disclosure}
          aria-expanded={open}
          aria-controls="sidebar-favorites-list"
          aria-label="Favorites list"
          onClick={() => {
            shell.toggleFavorites();
          }}
        >
          <ChevronRight aria-hidden="true" />
        </button>
      </div>
      <ul
        id="sidebar-favorites-list"
        className={styles.nav}
        aria-labelledby="sidebar-favorites"
        hidden={!open}
      >
        {items.map((item) => (
          <FavoriteRow key={item.id} id={item.id}>
            <Link to={item.href} activeOptions={{ exact: true }} className={styles.item}>
              {item.kind === 'issue' ? (
                <CircleDot aria-hidden="true" />
              ) : item.kind === 'label' ? (
                <Tag aria-hidden="true" />
              ) : item.kind === 'user' ? (
                <UserRound aria-hidden="true" />
              ) : item.kind === 'team' ? (
                <Users aria-hidden="true" />
              ) : item.kind === 'cycle' ? (
                <RefreshCw aria-hidden="true" />
              ) : item.icon === null ? (
                <Layers aria-hidden="true" />
              ) : (
                <ViewIcon icon={item.icon} color={item.color} />
              )}
              <span className={styles.workspaceName}>{item.name}</span>
            </Link>
            <IconButton
              size="sm"
              icon={<X />}
              aria-label={`Remove ${item.name} from favorites`}
              onClick={() => {
                remove(item.id);
              }}
            />
          </FavoriteRow>
        ))}
      </ul>
    </>
  );
}
