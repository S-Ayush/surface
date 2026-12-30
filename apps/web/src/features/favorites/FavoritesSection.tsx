// The sidebar's Favorites (SPEC-021 §3.7; PLAN-021 S19), in the user's order, read from the
// replica. Hidden with none. A favorite whose target isn't in the replica is not drawn.
import { favoriteItems, type FavoriteItem as Favorite } from './favorite-items.js';
import { notHeldIssueFavorites, useIssueSummaries } from './favorite-source.js';
import { copyText } from '../members/reset-link.js';
import labelStyles from '../labels/LabelPage.module.css';
import { FavoriteRow } from './FavoriteRow.js';
import { favoriteRemove } from '@surface/operations';
import { FavoriteItem, ViewIcon, toast } from '@surface/ui';
import { Link } from '@tanstack/react-router';
import {
  ChevronRight,
  CircleDot,
  FolderKanban,
  Layers,
  RefreshCw,
  UserRound,
  Users,
} from 'lucide-react';
import { useCallback, useMemo } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { useShell } from '../../shell/ShellContext.js';
import styles from '../../shell/Shell.module.css';

export function FavoritesSection() {
  const app = useApp();
  const missing = useObserved(
    useCallback((): string => {
      const store = app.readyStore;
      const me = app.session?.userId;
      return store === null || me === undefined
        ? ''
        : notHeldIssueFavorites(store.pool, me).join(',');
    }, [app]),
  );
  const summaries = useIssueSummaries(missing);
  const stored = useObserved(
    useCallback((): string => {
      const store = app.readyStore;
      const me = app.session?.userId;
      if (store === null || me === undefined) return '[]';
      return JSON.stringify(favoriteItems(store.pool, me, summaries));
    }, [app, summaries]),
  );
  const items = useMemo(() => JSON.parse(stored) as Favorite[], [stored]);
  if (items.length === 0) return null;
  return <FavoriteList items={items} />;
}

function copyUrl(href: string) {
  const url = new URL(href, window.location.origin).href;
  void copyText(url, navigator.clipboard).then((ok) => {
    toast(
      ok
        ? { message: 'URL copied.' }
        : { tone: 'danger', message: 'The URL could not be copied. Open it and copy the address.' },
    );
  });
}

function itemIcon(item: Favorite) {
  switch (item.kind) {
    case 'issue':
      return <CircleDot aria-hidden="true" />;
    case 'label':
      return (
        <span
          className={labelStyles.dot}
          style={{ backgroundColor: `var(--label-${item.color ?? 'gray'})` }}
          aria-hidden="true"
        />
      );
    case 'user':
      return <UserRound aria-hidden="true" />;
    case 'team':
      return <Users aria-hidden="true" />;
    case 'cycle':
      return <RefreshCw aria-hidden="true" />;
    case 'view':
    case 'project': {
      if (item.icon !== null) return <ViewIcon icon={item.icon} color={item.color} />;
      // The icon the sidebar gives the pages of that kind.
      return item.kind === 'project' ? (
        <FolderKanban aria-hidden="true" />
      ) : (
        <Layers aria-hidden="true" />
      );
    }
  }
}

function FavoriteList({ items }: { items: readonly Favorite[] }) {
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
            {/* Right-click or the context-menu key: the two commands of a favorite (§3.7 item 4). */}
            <FavoriteItem
              name={item.name}
              menu={[
                {
                  type: 'item',
                  label: 'Copy URL',
                  disabled: item.href === '',
                  onSelect: () => {
                    copyUrl(item.href);
                  },
                },
                {
                  type: 'item',
                  label: 'Remove favorite',
                  onSelect: () => {
                    remove(item.id);
                  },
                },
              ]}
              onRemove={() => {
                remove(item.id);
              }}
            >
              {item.href === '' ? (
                // Nothing to open yet, so it is no link: a link to "." would read as this page.
                <span tabIndex={0} aria-disabled="true" className={styles.item}>
                  {itemIcon(item)}
                  <span className={styles.workspaceName}>{item.name}</span>
                </span>
              ) : (
                <Link to={item.href} activeOptions={{ exact: true }} className={styles.item}>
                  {itemIcon(item)}
                  <span className={styles.workspaceName}>{item.name}</span>
                </Link>
              )}
            </FavoriteItem>
          </FavoriteRow>
        ))}
      </ul>
    </>
  );
}
