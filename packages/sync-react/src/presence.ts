// Presence in a page (SPEC-045 §5.2, ADR-0017): announces the page while mounted and gives who
// else is on it.
import { observe, type PresenceSubject, type PresenceUser } from '@surface/sync-client';
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { useSyncStore } from './context.js';

export interface Presence {
  /** Everyone else on the page; empty offline. */
  readonly users: readonly PresenceUser[];
  /** Call on each change the user makes: they show as editing until 10 s after the last. */
  readonly changed: () => void;
}

/**
 * The page `subject` (`issue:<id>`, `project:<id>`, `document:<id>`) is open while the component
 * is mounted; `''` announces nothing.
 */
export function usePresence(subject: PresenceSubject | ''): Presence {
  const store = useSyncStore();
  const handle = useRef<{ changed(): void } | undefined>(undefined);
  useEffect(() => {
    if (subject === '') return undefined;
    const opened = store.presence.open(subject);
    handle.current = opened;
    return () => {
      handle.current = undefined;
      opened.close();
    };
  }, [store, subject]);
  const source = useMemo(
    () => observe(() => (subject === '' ? [] : store.presence.users(subject))),
    [store, subject],
  );
  const users = useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot);
  const changed = useCallback(() => handle.current?.changed(), []);
  return useMemo(() => ({ users, changed }), [users, changed]);
}
