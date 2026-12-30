// One favorite in the sidebar, draggable to reorder (SPEC-021 §3.7 item 4; PLAN-021 S19). There is
// no menu or keyboard way to reorder, as in Linear (D9). A drop is one `favorite.reorder`.
import { favoriteRemove, favoriteReorder } from '@surface/operations';
import { toast } from '@surface/ui';
import { useState, type DragEvent, type ReactNode } from 'react';
import { useApp } from '../../app/context.js';
import { useNarrow } from '../filters/use-narrow.js';
import { useContextMenu } from '../context-menu/use-context-menu.js';
import { favoriteItems } from './favorite-items.js';
import styles from '../../shell/Shell.module.css';

const DRAG_TYPE = 'application/x-surface-favorite';

export function FavoriteRow({ id, children }: { id: string; children: ReactNode }) {
  // The sidebar renders outside the sync provider, so read the store from the app (null until ready).
  const app = useApp();
  const narrow = useNarrow();
  const [dragging, setDragging] = useState(false);
  const [line, setLine] = useState<'before' | 'after' | null>(null);

  const half = (event: DragEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return event.clientY > box.top + box.height / 2 ? 'after' : 'before';
  };
  const drop = (moved: string, where: 'before' | 'after') => {
    if (moved === id) return;
    const failed = () => {
      toast({ tone: 'danger', message: 'The favorite could not be moved. Try again.' });
    };
    const store = app.readyStore;
    if (store === null) {
      failed();
      return;
    }
    try {
      store
        .dispatch(favoriteReorder, {
          favorite: moved,
          ...(where === 'after' ? { after: id } : { before: id }),
        })
        .then(undefined, failed);
    } catch {
      failed();
    }
  };

  // Copy URL and Remove favorite, and nothing else (SPEC-021 §3.7 item 4).
  const item = () => {
    const me = app.session?.userId;
    return app.readyStore === null || me === undefined
      ? undefined
      : favoriteItems(app.readyStore.pool, me).find((favorite) => favorite.id === id);
  };
  const failed = (message: string) => () => {
    toast({ tone: 'danger', message });
  };
  const contextMenu = useContextMenu('favorite', item()?.name ?? 'Favorite', [
    {
      type: 'item',
      label: 'Copy URL',
      onSelect: () => {
        const href = item()?.href;
        if (href === undefined) return;
        const copied = failed("Couldn't copy. Allow clipboard access and try again.");
        void navigator.clipboard.writeText(`${window.location.origin}${href}`).then(() => {
          toast({ message: 'Copied link' });
        }, copied);
      },
    },
    {
      type: 'item',
      label: 'Remove favorite',
      onSelect: () => {
        const rejected = failed('Your favorites could not be changed. Try again.');
        app.readyStore?.dispatch(favoriteRemove, { favorite: id }).then(undefined, rejected);
      },
    },
  ]);

  return (
    <li
      {...contextMenu}
      className={styles.team}
      draggable={!narrow}
      data-dragging={dragging || undefined}
      data-drop={line ?? undefined}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData(DRAG_TYPE, id);
        setDragging(true);
      }}
      onDragEnd={() => {
        setDragging(false);
      }}
      onDragOver={(event) => {
        if (narrow || !event.dataTransfer.types.includes(DRAG_TYPE)) return;
        event.preventDefault();
        setLine(half(event));
      }}
      onDragLeave={() => {
        setLine(null);
      }}
      onDrop={(event) => {
        setLine(null);
        const moved = event.dataTransfer.getData(DRAG_TYPE);
        if (moved === '') return;
        event.preventDefault();
        drop(moved, half(event));
      }}
    >
      {children}
    </li>
  );
}
