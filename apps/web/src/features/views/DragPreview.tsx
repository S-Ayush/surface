// What follows the pointer while issues are dragged (SPEC-020 §3.6, SPEC-022 §3.4).
import { createPortal } from 'react-dom';
import styles from './DragPreview.module.css';
import type { Dragging } from './useBoardDrag.js';

export function DragPreview({ dragging }: { dragging: Dragging }) {
  return createPortal(
    <div
      aria-hidden="true"
      className={styles.preview}
      style={{ left: dragging.x, top: dragging.y }}
    >
      <span className={styles.identifier}>{dragging.identifier}</span>
      <span className={styles.title}>{dragging.title}</span>
      {dragging.ids.size > 1 && <span className={styles.count}>{dragging.ids.size}</span>}
    </div>,
    document.body,
  );
}
