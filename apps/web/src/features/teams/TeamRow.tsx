// A team's header row in the sidebar, draggable to reorder the teams (SPEC-021 §3.12; PLAN-021
// S20). A drop is one `user.updatePreferences` with every shown team in its new order.
import { userUpdatePreferences } from '@surface/operations';
import { toast } from '@surface/ui';
import { useState, type DragEvent, type ReactNode } from 'react';
import { useApp } from '../../app/context.js';
import { useNarrow } from '../filters/use-narrow.js';
import styles from '../../shell/Shell.module.css';
import { rowTargetProps } from '../context-menu/row-commands.js';
import { teamOrderAfterDrop } from './team-order.js';

const DRAG_TYPE = 'application/x-surface-team';

export function TeamRow({
  teamId,
  teamIds,
  children,
}: {
  teamId: string;
  teamIds: readonly string[];
  children: ReactNode;
}) {
  // The sidebar renders outside the sync provider, so read the store from the app (null until ready).
  const app = useApp();
  const narrow = useNarrow();
  const [dragging, setDragging] = useState(false);
  const [line, setLine] = useState<'before' | 'after' | null>(null);
  const draggable = !narrow && teamIds.length > 1;

  const half = (event: DragEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return event.clientY > box.top + box.height / 2 ? 'after' : 'before';
  };
  const drop = (moved: string, after: boolean) => {
    const next = teamOrderAfterDrop(teamIds, moved, teamId, after);
    if (next === null) return;
    const failed = () => {
      toast({ tone: 'danger', message: 'The team order could not be saved. Try again.' });
    };
    const store = app.readyStore;
    if (store === null) {
      failed();
      return;
    }
    try {
      store.dispatch(userUpdatePreferences, { teamOrder: next }).then(undefined, failed);
    } catch {
      failed();
    }
  };

  return (
    <div
      // Right-click: the team's commands (SPEC-022 §3.11).
      {...rowTargetProps('team', teamId)}
      className={styles.team}
      draggable={draggable}
      data-dragging={dragging || undefined}
      data-drop={line ?? undefined}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData(DRAG_TYPE, teamId);
        setDragging(true);
      }}
      onDragEnd={() => {
        setDragging(false);
      }}
      onDragOver={(event) => {
        if (!draggable || !event.dataTransfer.types.includes(DRAG_TYPE)) return;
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
        drop(moved, half(event) === 'after');
      }}
    >
      {children}
    </div>
  );
}
