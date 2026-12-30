// A list beside a detail pane with a resizable divider (SPEC-040 §7; PLAN-040 S5). The Inbox uses
// it, and triage will (PLAN-042 S5), so it knows nothing about either. Below 768 px only the list
// shows: the page opens a row's own page instead. The list's width is kept per device.
import { useCallback, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import styles from './SplitView.module.css';

export const SPLIT_DEFAULT = 360;
export const SPLIT_MIN = 280;
export const SPLIT_MAX = 480;
const STEP = 16;

const NARROW_QUERY = '(max-width: 767.98px)';

function subscribe(onChange: () => void): () => void {
  const query = window.matchMedia(NARROW_QUERY);
  query.addEventListener('change', onChange);
  return () => {
    query.removeEventListener('change', onChange);
  };
}

/** Whether there is room for the list only. */
export function useSplitNarrow(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(NARROW_QUERY).matches,
    () => false,
  );
}

export const clampSplit = (width: number): number =>
  Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, Math.round(width)));

function readWidth(key: string): number {
  try {
    const stored = Number(window.localStorage.getItem(key) ?? Number.NaN);
    return Number.isFinite(stored) && stored > 0 ? clampSplit(stored) : SPLIT_DEFAULT;
  } catch {
    return SPLIT_DEFAULT;
  }
}

function saveWidth(key: string, width: number): void {
  try {
    window.localStorage.setItem(key, String(width));
  } catch {
    // Private windows: the width lasts as long as the page.
  }
}

export type SplitViewProps = {
  list: ReactNode;
  detail: ReactNode;
  /** The `localStorage` key of this view's list width. */
  storageKey: string;
  /** Names the list column and its divider, like "Notifications". */
  listLabel: string;
  detailLabel: string;
};

export function SplitView({ list, detail, storageKey, listLabel, detailLabel }: SplitViewProps) {
  const narrow = useSplitNarrow();
  const [width, setWidth] = useState(() => readWidth(storageKey));
  const drag = useRef<{ x: number; width: number } | null>(null);
  const resize = useCallback(
    (next: number) => {
      const clamped = clampSplit(next);
      setWidth(clamped);
      saveWidth(storageKey, clamped);
    },
    [storageKey],
  );
  const endDrag = () => {
    drag.current = null;
  };

  return (
    <div className={styles.split} data-narrow={narrow || undefined}>
      <section className={styles.list} aria-label={listLabel} style={narrow ? {} : { width }}>
        {list}
      </section>
      {!narrow && (
        <>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={`Resize ${listLabel.toLowerCase()}`}
            aria-valuemin={SPLIT_MIN}
            aria-valuemax={SPLIT_MAX}
            aria-valuenow={width}
            tabIndex={0}
            className={styles.divider}
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              drag.current = { x: event.clientX, width };
            }}
            onPointerMove={(event) => {
              const start = drag.current;
              if (start !== null) resize(start.width + event.clientX - start.x);
            }}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onLostPointerCapture={endDrag}
            onKeyDown={(event) => {
              if (event.key === 'ArrowLeft') resize(width - STEP);
              else if (event.key === 'ArrowRight') resize(width + STEP);
              else if (event.key === 'Home') resize(SPLIT_MIN);
              else if (event.key === 'End') resize(SPLIT_MAX);
              else return;
              event.preventDefault();
            }}
          />
          <section className={styles.detail} aria-label={detailLabel}>
            {detail}
          </section>
        </>
      )}
    </div>
  );
}
