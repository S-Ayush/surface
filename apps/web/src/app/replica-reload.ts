// When the replica is replaced (a resync), access may have changed: nothing the server said before
// may stay on screen (SPEC-045 E-6, permissions §5). Whatever holds a server answer drops it here.
import type { SyncStore } from '@surface/sync-client';
import { reaction } from 'mobx';
import { useEffect, useState } from 'react';
import { useApp } from './context.js';

/** Runs `reloaded` each time the store stops being ready. Returns the way to stop. */
export function onReplicaReload(
  store: Pick<SyncStore, 'status'>,
  reloaded: () => void,
): () => void {
  return reaction(
    () => store.status === 'ready',
    (ready) => {
      if (!ready) reloaded();
    },
  );
}

/** How often the replica was reloaded while mounted: tag an answer with it, and drop an older one. */
export function useReplicaReloads(): number {
  const app = useApp();
  const store = app.store;
  const [reloads, setReloads] = useState(0);
  useEffect(() => {
    if (store === null) return;
    return onReplicaReload(store, () => {
      setReloads((n) => n + 1);
    });
  }, [store]);
  return reloads;
}
