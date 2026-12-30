// Dragging issues in a list or on a board (SPEC-020 §3.6; PLAN-020 S20), on pointer events. A drag
// starts after 4 px, `Esc` cancels it, a drop outside any group does nothing, and near an edge the
// layout scrolls. The layout says what is under the pointer; `move-commands.ts` sends the move.
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { useCommand } from '../../shortcuts/ShortcutProvider.js';
import type { MoveItem, MoveRequest } from './move-commands.js';

const START_DISTANCE = 4;
/** How close to an edge the pointer scrolls, and the most px per frame. */
const EDGE = 48;
const MAX_STEP = 18;

export type DropHit = Omit<MoveRequest, 'items'>;

export interface DragSubject {
  readonly issueId: string;
  readonly identifier: string;
  readonly title: string;
  /** The grabbed copy: under Label grouping an issue has several. */
  readonly rowKey: string;
}

export interface DragOptions<H extends DropHit> {
  readonly hitAt: (x: number, y: number) => H | null;
  /** The dragged issue, or the whole selection when it is part of one. */
  readonly itemsFor: (subject: DragSubject) => readonly MoveItem[];
  /** `items` are read again at the drop, so a change during the drag counts (E20). */
  readonly onDrop: (items: readonly MoveItem[], hit: H, subject: DragSubject) => void;
  readonly scroller: () => HTMLElement | null;
}

export interface Dragging {
  readonly ids: ReadonlySet<string>;
  readonly identifier: string;
  readonly title: string;
  readonly x: number;
  readonly y: number;
}

export interface IssueDrag<H extends DropHit> {
  readonly over: H | null;
  readonly dragging: Dragging | null;
  readonly start: (event: PointerEvent, subject: DragSubject) => void;
  /** True once after a drag ended: the click that follows it must not open the issue. */
  readonly swallowClick: () => boolean;
}

interface Gesture {
  readonly pointerId: number;
  readonly x: number;
  readonly y: number;
  readonly subject: DragSubject;
  items: readonly MoveItem[] | null;
  at: { x: number; y: number };
}

/** Px to scroll in one frame for a pointer at `at` between `from` and `to`. */
export function edgeStep(at: number, from: number, to: number): number {
  if (at < from + EDGE) return -Math.ceil((Math.min(EDGE, from + EDGE - at) / EDGE) * MAX_STEP);
  if (at > to - EDGE) return Math.ceil((Math.min(EDGE, at - (to - EDGE)) / EDGE) * MAX_STEP);
  return 0;
}

export function useIssueDrag<H extends DropHit>(options: DragOptions<H>): IssueDrag<H> {
  const gesture = useRef<Gesture | null>(null);
  const dragged = useRef(false);
  const [state, setState] = useState<{ over: H | null; dragging: Dragging | null }>({
    over: null,
    dragging: null,
  });
  const [active, setActive] = useState(false);
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });
  const cancel = () => {
    if (gesture.current !== null && gesture.current.items !== null) {
      // The release that follows must not open the card under it.
      document.addEventListener(
        'pointerup',
        () => {
          dragged.current = true;
          window.setTimeout(() => {
            dragged.current = false;
          }, 0);
        },
        { capture: true, once: true },
      );
    }
    gesture.current = null;
    setActive(false);
    setState({ over: null, dragging: null });
  };

  useEffect(() => {
    if (!active) return;
    let frame = 0;
    const show = () => {
      const current = gesture.current;
      if (current === null || current.items === null) return;
      setState({
        over: latest.current.hitAt(current.at.x, current.at.y),
        dragging: {
          ids: new Set(current.items.map((item) => item.id)),
          identifier: current.subject.identifier,
          title: current.subject.title,
          ...current.at,
        },
      });
    };
    const autoscroll = () => {
      frame = window.requestAnimationFrame(autoscroll);
      const current = gesture.current;
      const element = latest.current.scroller();
      if (current === null || current.items === null || element === null) return;
      const box = element.getBoundingClientRect();
      const top = edgeStep(current.at.y, box.top, box.bottom);
      const left = edgeStep(current.at.x, box.left, box.right);
      if (top === 0 && left === 0) return;
      const before = [element.scrollTop, element.scrollLeft];
      element.scrollTop += top;
      element.scrollLeft += left;
      if (before[0] !== element.scrollTop || before[1] !== element.scrollLeft) show();
    };
    frame = window.requestAnimationFrame(autoscroll);
    const end = () => {
      gesture.current = null;
      setActive(false);
      setState({ over: null, dragging: null });
    };
    const onMove = (event: globalThis.PointerEvent) => {
      const current = gesture.current;
      if (current === null || event.pointerId !== current.pointerId) return;
      // The button came up where the page couldn't hear it.
      if (event.buttons === 0) {
        end();
        return;
      }
      current.at = { x: event.clientX, y: event.clientY };
      if (current.items === null) {
        if (Math.hypot(event.clientX - current.x, event.clientY - current.y) < START_DISTANCE) {
          return;
        }
        current.items = latest.current.itemsFor(current.subject);
        window.getSelection()?.removeAllRanges();
      }
      event.preventDefault();
      show();
    };
    const onUp = (event: globalThis.PointerEvent) => {
      const current = gesture.current;
      if (current === null || event.pointerId !== current.pointerId) return;
      end();
      if (current.items === null) return;
      dragged.current = true;
      window.setTimeout(() => {
        dragged.current = false;
      }, 0);
      const hit = latest.current.hitAt(event.clientX, event.clientY);
      if (hit !== null) {
        const items = latest.current.itemsFor(current.subject);
        latest.current.onDrop(items, hit, current.subject);
      }
    };
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', end);
    window.addEventListener('blur', end);
    return () => {
      window.removeEventListener('blur', end);
      window.cancelAnimationFrame(frame);
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', end);
    };
  }, [active]);

  useCommand('ui:escape', cancel, { when: () => active, level: 'page' });

  return {
    ...state,
    start: (event, subject) => {
      // Mouse and pen only: on touch the same gesture scrolls.
      if (event.button !== 0 || event.pointerType === 'touch') return;
      if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
      // Not from a pill or a checkbox inside the row.
      if (event.target instanceof Element && event.target.closest('button, a') !== null) return;
      const at = { x: event.clientX, y: event.clientY };
      gesture.current = {
        pointerId: event.pointerId,
        ...at,
        at,
        subject,
        items: null,
      };
      setActive(true);
    },
    swallowClick: () => dragged.current,
  };
}
