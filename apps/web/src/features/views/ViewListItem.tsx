// One row of the Views pages (SPEC-021 §3.5; PLAN-021 S18): icon, name, scope, owner, star and the
// view menu, which right-click opens too.
import { FilterSchema, readViewState } from '@surface/domain';
import { CustomView } from '@surface/domain/model';
import { Avatar, ContextMenu, IconButton, Menu, ViewIcon, type MenuEntry } from '@surface/ui';
import { Link } from '@tanstack/react-router';
import { Layers, MoreHorizontal } from 'lucide-react';
import { useState } from 'react';
import { useApp } from '../../app/context.js';
import { FavoriteButton, useFavorite } from '../favorites/FavoriteButton.js';
import { CreateViewDialog } from './CreateViewDialog.js';
import { copyViewUrl, DeleteViewDialog } from './DeleteViewDialog.js';
import { EditViewDialog } from './EditViewDialog.js';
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
  const app = useApp();
  const [dialog, setDialog] = useState<'edit' | 'duplicate' | 'delete' | null>(null);
  const favorite = useFavorite({ view: view.id });
  const close = () => {
    setDialog(null);
  };
  // The server decides; this only keeps the item out of the menu of someone it would refuse.
  const mayDelete = view.ownerId === app.session?.userId || app.isAdmin() === true;
  // After the menu has closed, so its focus return doesn't take focus from the dialog.
  const open = (next: 'edit' | 'duplicate' | 'delete') => () => {
    window.setTimeout(() => {
      setDialog(next);
    }, 0);
  };
  const items: MenuEntry[] = [
    { type: 'item', label: 'Edit view…', onSelect: open('edit') },
    ...(view.project
      ? []
      : ([{ type: 'item', label: 'Duplicate view…', onSelect: open('duplicate') }] as const)),
    {
      type: 'item',
      label: 'Copy view URL',
      onSelect: () => {
        copyViewUrl(view.href);
      },
    },
    {
      type: 'item',
      label: favorite.id === null ? 'Add to favorites' : 'Remove favorite',
      onSelect: favorite.toggle,
    },
    ...(mayDelete
      ? ([
          { type: 'separator' },
          { type: 'item', label: 'Delete view…', onSelect: open('delete') },
        ] as const)
      : []),
  ];

  return (
    <li className={styles.item}>
      <ContextMenu items={items}>
        <div className={styles.row}>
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
          <Menu
            align="end"
            trigger={
              <IconButton
                size="sm"
                icon={<MoreHorizontal />}
                aria-label={`Actions for ${view.name}`}
              />
            }
            items={items}
          />
        </div>
      </ContextMenu>
      {dialog === 'edit' && <EditViewDialog viewId={view.id} onClose={close} />}
      {dialog === 'duplicate' && <DuplicateView view={view} onClose={close} />}
      {dialog === 'delete' && (
        <DeleteViewDialog
          viewId={view.id}
          name={view.name}
          lists={view.project ? 'projects' : 'issues'}
          open
          onClose={close}
        />
      )}
    </li>
  );
}

export function DuplicateView({
  view,
  onClose,
}: {
  view: Pick<ViewItemRow, 'id' | 'name' | 'scope' | 'teamId' | 'teamKey'>;
  onClose: () => void;
}) {
  const app = useApp();
  const source = app.readyStore?.pool.get(CustomView, view.id);
  const parsed = FilterSchema.safeParse(source?.filters);
  if (source === undefined || !parsed.success) return null;
  return (
    <CreateViewDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      teamId={view.teamId ?? undefined}
      teamKey={view.teamKey ?? undefined}
      scope={view.scope === 'team' ? (view.teamId ?? 'workspace') : view.scope}
      builtIn={undefined}
      filter={parsed.data}
      display={readViewState(source.display)}
      initialName={`${view.name} copy`}
      sourceViewId={view.id}
    />
  );
}
