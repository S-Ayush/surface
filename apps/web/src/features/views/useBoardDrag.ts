// Dragging a card to another column or lane (SPEC-020 §3.6; PLAN-020 S20), on pointer events. A
// drag starts after 4 px, `Esc` cancels it, and a drop outside the grid does nothing.
import { Issue, Team } from '@surface/domain/model';
import type { ViewState } from '@surface/domain';
import { issueUpdate } from '@surface/operations';
import { useSyncStore } from '@surface/sync-react';
import { toast, type VirtualGridHandle } from '@surface/ui';
import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { useApp } from '../../app/context.js';
import { useCommand } from '../../shortcuts/ShortcutProvider.js';
import { announce } from '../issues/announcer.js';
import type { ListScope } from '../issues/list-model.js';
import { readGroupLookups } from '../issues/view-groups.js';
import { resolveDrop, type BoardCell } from './drop-resolve.js';
import type { BoardCardRow } from './useBoardRows.js';

const START_DISTANCE = 4;

export interface BoardDragOptions {
  readonly scope: ListScope;
  readonly state: ViewState;
  readonly grid: RefObject<VirtualGridHandle | null>;
  readonly cellAt: (lane: number, column: number) => BoardCell | null;
}

interface Gesture {
  readonly pointerId: number;
  readonly x: number;
  readonly y: number;
  readonly row: BoardCardRow;
  readonly from: BoardCell;
  dragging: boolean;
}

export interface BoardDrag {
  /** The cell under the pointer while a card is being dragged. */
  readonly over: { readonly lane: number; readonly column: number } | null;
  readonly start: (event: PointerEvent, row: BoardCardRow, from: BoardCell | null) => void;
  /** True once after a drag ended: the click that follows it must not open the issue. */
  readonly swallowClick: () => boolean;
}

export function useBoardDrag(options: BoardDragOptions): BoardDrag {
  const app = useApp();
  const store = useSyncStore();
  const gesture = useRef<Gesture | null>(null);
  const dragged = useRef(false);
  const [over, setOver] = useState<BoardDrag['over']>(null);
  const [active, setActive] = useState(false);
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });

  useEffect(() => {
    if (!active) return;
    const end = () => {
      gesture.current = null;
      setActive(false);
      setOver(null);
    };
    const onMove = (event: globalThis.PointerEvent) => {
      const current = gesture.current;
      if (current === null || event.pointerId !== current.pointerId) return;
      if (!current.dragging) {
        if (Math.hypot(event.clientX - current.x, event.clientY - current.y) < START_DISTANCE) {
          return;
        }
        current.dragging = true;
      }
      const hit = latest.current.grid.current?.cellAt(event.clientX, event.clientY) ?? null;
      setOver((before) =>
        before?.lane === hit?.lane && before?.column === hit?.column ? before : hit,
      );
    };
    const onUp = (event: globalThis.PointerEvent) => {
      const current = gesture.current;
      if (current === null || event.pointerId !== current.pointerId) return;
      end();
      if (!current.dragging) return;
      dragged.current = true;
      window.setTimeout(() => {
        dragged.current = false;
      }, 0);
      const hit = latest.current.grid.current?.cellAt(event.clientX, event.clientY) ?? null;
      const to = hit === null ? null : latest.current.cellAt(hit.lane, hit.column);
      const ready = app.readyStore;
      if (to === null || ready === null) return;
      const issue = ready.pool.get(Issue, current.row.issueId);
      // Deleted while it was being dragged (E20).
      if (issue === undefined || issue.deletedAt !== null || issue.archivedAt !== null) return;
      const { scope, state } = latest.current;
      const outcome = resolveDrop(
        issue.id,
        {
          teamId: issue.teamId,
          statusId: issue.statusId,
          assigneeId: issue.assigneeId,
          priority: issue.priority,
          labelIds: issue.labelIds,
          identifier: current.row.identifier,
        },
        state,
        current.from,
        to,
        {
          ...readGroupLookups(ready.pool, scope),
          privateTeamIds: new Set(
            ready.pool
              .all(Team)
              .filter((team) => team.private)
              .map((team) => team.id),
          ),
        },
      );
      if (outcome.kind === 'same') return;
      if (outcome.kind === 'refused') {
        toast({ message: outcome.message });
        return;
      }
      const failed = () => {
        toast({ tone: 'danger', message: 'The issue could not be moved. Try again.' });
      };
      try {
        store.dispatch(issueUpdate, outcome.input).then(undefined, failed);
        announce(`Moved ${current.row.identifier}`);
      } catch (error) {
        if (error instanceof Error) toast({ message: error.message });
        else failed();
      }
    };
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', end);
    return () => {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', end);
    };
  }, [active, app, store]);

  useCommand(
    'ui:escape',
    () => {
      gesture.current = null;
      setActive(false);
      setOver(null);
    },
    { when: () => active },
  );

  return {
    over,
    start: (event, row, from) => {
      // Mouse and pen only: on touch the same gesture scrolls the board.
      if (from === null || event.button !== 0 || event.pointerType === 'touch' || row.pending) {
        return;
      }
      if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
      gesture.current = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        row,
        from,
        dragging: false,
      };
      setActive(true);
    },
    swallowClick: () => dragged.current,
  };
}
