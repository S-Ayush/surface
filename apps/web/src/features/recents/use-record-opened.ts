// Mounts the recents recorder on a page (PLAN-023 S20, S22).
import { uuidv7 } from '@surface/domain';
import { recentRecord } from '@surface/operations';
import type { SyncStore } from '@surface/sync-client';
import { useEffect } from 'react';
import { useApp } from '../../app/context.js';
import { createRecorder, type OpenedTarget } from './recorder.js';

// One recorder per store, so the 10 s limit holds across pages of this tab.
const recorders = new WeakMap<SyncStore, ReturnType<typeof createRecorder>>();

function recorderFor(store: SyncStore) {
  let recorder = recorders.get(store);
  if (recorder === undefined) {
    recorder = createRecorder({
      record: (target: OpenedTarget) => {
        // History is a convenience: a refusal is never worth interrupting anyone for.
        try {
          store.dispatch(recentRecord, { id: uuidv7(), target }).then(undefined, () => undefined);
        } catch {
          // The store can't take a mutation now.
        }
      },
      now: () => Date.now(),
      after: (ms, run) => {
        const timer = setTimeout(run, ms);
        return () => {
          clearTimeout(timer);
        };
      },
    });
    recorders.set(store, recorder);
  }
  return recorder;
}

/** Records the issue or the profile this page shows. `null` records nothing. */
export function useRecordOpened(kind: 'issue' | 'user', id: string | null): void {
  const app = useApp();
  useEffect(() => {
    const store = app.readyStore;
    if (store === null || id === null) return;
    return recorderFor(store).opened(kind === 'issue' ? { issue: id } : { user: id });
  }, [app, kind, id]);
}
