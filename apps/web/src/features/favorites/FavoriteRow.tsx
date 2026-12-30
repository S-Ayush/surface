// One favorite in the sidebar, draggable to reorder (SPEC-021 §3.7 item 4; PLAN-021 S19). There is
// no menu or keyboard way to reorder, as in Linear (D9). A drop is one `favorite.reorder`.
import { favoriteRemove, favoriteReorder } from '@surface/operations';
import { toast } from '@surface/ui';
import { useState, type DragEvent, type ReactNode } from 'react';
import { useApp } from '../../app/context.js';
import { useNarrow } from '../filters/use-narrow.js';
import { useRowTarget } from '../context-menu/row-commands.js';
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

  // Copy URL and Remove favorite, and nothing else (SPEC-021 §3.7 item 4): the `favorite` commands.
  const contextMenu = useRowTarget('favorite', 'Favorite', [], id);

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
