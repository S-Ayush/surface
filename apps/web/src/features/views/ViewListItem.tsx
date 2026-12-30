// One row of the Views pages (SPEC-021 §3.5; PLAN-021 S18): icon, name, scope, owner, star and the
// view menu, which right-click opens too.
import { Avatar, IconButton, ViewIcon } from '@surface/ui';
import { Link } from '@tanstack/react-router';
import { Layers, MoreHorizontal } from 'lucide-react';
import { openContextMenuAt } from '../../command-menu/context-targets.js';
import { FavoriteButton } from '../favorites/FavoriteButton.js';
import { useViewMenu } from './useViewMenu.js';
import type { ViewListRow } from './views-list.js';
import styles from './ViewsPage.module.css';

export type ViewItemRow = ViewListRow & {
  readonly project: boolean;
  readonly where: string;
  readonly href: string;
  readonly ownerId: string;
  readonly ownerName: string;
  readonly ownerAvatar: string | null;
  readonly teamKey: string | null;
};

export function ViewListItem({ view }: { view: ViewItemRow }) {
  const { menu, dialogs } = useViewMenu(view);

  return (
    <li className={styles.item}>
      <div className={styles.row} {...menu}>
        <Link to={view.href} className={styles.link} data-view-row="">
          {view.icon === null ? (
            <Layers aria-hidden="true" />
          ) : (
            <ViewIcon icon={view.icon} color={view.color} />
          )}
          <span className={styles.name}>{view.name}</span>
          <span className={styles.where}>{view.where}</span>
          <span className={styles.owner} title={`Owner: ${view.ownerName}`}>
            <Avatar
              name={view.ownerName}
              size={20}
              {...(view.ownerAvatar === null ? {} : { src: view.ownerAvatar })}
            />
          </span>
        </Link>
        <FavoriteButton target={{ view: view.id }} />
        <IconButton
          size="sm"
          icon={<MoreHorizontal />}
          aria-label={`Actions for ${view.name}`}
          aria-haspopup="menu"
          onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            openContextMenuAt(event.currentTarget, { x: box.left, y: box.bottom });
          }}
        />
      </div>
      {dialogs}
    </li>
  );
}
