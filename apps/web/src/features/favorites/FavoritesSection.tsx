// The sidebar's Favorites (SPEC-021 §3.7; PLAN-021 S19), in the user's order, read from the
// replica. Hidden with none. A favorite whose target isn't in the replica is not drawn.
import { issuePath, issueIdentifier } from '@surface/domain';
import { CustomView, Favorite, Issue, Label, Team, User } from '@surface/domain/model';
import { profilePath } from '../directory/profile-path.js';
import { labelPath } from '../labels/label-page-model.js';
import { favoriteRemove } from '@surface/operations';
import { useSyncStore } from '@surface/sync-react';
import { IconButton, ViewIcon, toast } from '@surface/ui';
import { Link } from '@tanstack/react-router';
import { CircleDot, Layers, Tag, UserRound, Users, X } from 'lucide-react';
import { useCallback, useMemo } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { teamTabPath, viewPath } from '../views/team-tab-paths.js';
import styles from '../../shell/Shell.module.css';

interface Item {
  readonly id: string;
  readonly name: string;
  readonly href: string;
  readonly kind: 'issue' | 'view' | 'team' | 'label' | 'user';
  readonly icon: string | null;
  readonly color: string | null;
}

const TAB_NAMES = { all: 'All issues', active: 'Active', backlog: 'Backlog' } as const;

export function FavoritesSection() {
  const app = useApp();
  const stored = useObserved(
    useCallback((): string => {
      const store = app.readyStore;
      const me = app.session?.userId;
      if (store === null || me === undefined) return '[]';
      const { pool } = store;
      const rows = pool
        .all(Favorite)
        .filter((favorite) => favorite.userId === me)
        .sort((a, b) => (a.sortOrder < b.sortOrder ? -1 : a.sortOrder > b.sortOrder ? 1 : 0));
      const items: Item[] = [];
      for (const row of rows) {
        const team = row.teamId === null ? undefined : pool.get(Team, row.teamId);
        const plain = { id: row.id, icon: null, color: null };
        if (row.target === 'team' && team !== undefined) {
          items.push({
            ...plain,
            kind: 'team',
            name: team.name,
            href: teamTabPath(team.key, 'all'),
          });
        } else if (row.target === 'teamView' && team !== undefined && row.tab !== null) {
          items.push({
            ...plain,
            kind: 'view',
            name: `${team.key} ${TAB_NAMES[row.tab]}`,
            href: teamTabPath(team.key, row.tab),
          });
        } else if (row.target === 'view' && row.viewId !== null) {
          const view = pool.get(CustomView, row.viewId);
          if (view !== undefined) {
            items.push({
              id: row.id,
              kind: 'view',
              name: view.name,
              href: viewPath(view.id),
              icon: view.icon,
              color: view.color,
            });
          }
        } else if (row.target === 'label' && row.labelId !== null) {
          const label = pool.get(Label, row.labelId);
          const owner =
            label === undefined || label.teamId === null ? undefined : pool.get(Team, label.teamId);
          // A workspace label has no page yet, so it is not drawn.
          if (label !== undefined && owner !== undefined) {
            items.push({
              ...plain,
              kind: 'label',
              name: label.name,
              href: labelPath(label.id, owner.key),
            });
          }
        } else if (row.target === 'user' && row.targetUserId !== null) {
          const user = pool.get(User, row.targetUserId);
          if (user !== undefined) {
            items.push({
              ...plain,
              kind: 'user',
              name: user.name,
              href: profilePath(user.displayName),
            });
          }
        } else if (row.target === 'issue' && row.issueId !== null) {
          const issue = pool.get(Issue, row.issueId);
          if (issue === undefined || issue.archivedAt !== null || issue.deletedAt !== null)
            continue;
          const owner = pool.get(Team, issue.teamId);
          if (owner === undefined || issue.number === null) continue;
          const identifier = issueIdentifier(owner.key, issue.number);
          items.push({
            ...plain,
            kind: 'issue',
            name: `${identifier} ${issue.title}`,
            href: issuePath(identifier, issue.title),
          });
        }
      }
      return JSON.stringify(items);
    }, [app]),
  );
  const items = useMemo(() => JSON.parse(stored) as Item[], [stored]);
  if (items.length === 0) return null;
  return <FavoriteList items={items} />;
}

function FavoriteList({ items }: { items: readonly Item[] }) {
  const store = useSyncStore();
  const remove = (id: string) => {
    const failed = () => {
      toast({ tone: 'danger', message: 'The favorite could not be removed. Try again.' });
    };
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
      </div>
      <ul className={styles.nav} aria-labelledby="sidebar-favorites">
        {items.map((item) => (
          <li key={item.id} className={styles.team}>
            <Link to={item.href} activeOptions={{ exact: true }} className={styles.item}>
              {item.kind === 'issue' ? (
                <CircleDot aria-hidden="true" />
              ) : item.kind === 'label' ? (
                <Tag aria-hidden="true" />
              ) : item.kind === 'user' ? (
                <UserRound aria-hidden="true" />
              ) : item.kind === 'team' ? (
                <Users aria-hidden="true" />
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
          </li>
        ))}
      </ul>
    </>
  );
}
