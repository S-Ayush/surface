// The description peek shows for an issue the replica doesn't hold (SPEC-023 §3.2 item 10): the
// same `issue.get` the read-only issue page shows it from. Kept in memory only.
import { isDocJson, type DocNodeJSON } from '@surface/domain';
import { useCallback, useEffect, useState } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { useReplicaReloads } from '../../app/replica-reload.js';
import { useIssueApi } from './issue-api.js';

export interface RemoteDescription {
  readonly state: 'loading' | 'ready' | 'offline' | 'error';
  readonly description?: { readonly doc: DocNodeJSON };
}

/** Undefined `ref`: nothing to ask. */
export function useRemoteDescription(ref: string | undefined): RemoteDescription | undefined {
  const app = useApp();
  const api = useIssueApi();
  const online = useObserved(useCallback(() => app.online(), [app]));
  const reloads = useReplicaReloads();
  const [answer, setAnswer] = useState<
    RemoteDescription & { readonly ref: string; readonly reloads: number }
  >();

  useEffect(() => {
    if (ref === undefined || !online) return;
    let stale = false;
    const settle = (next: RemoteDescription) => {
      if (!stale) setAnswer({ ref, reloads, ...next });
    };
    void api.get(ref).then(
      (got) => {
        const doc = got.ok ? got.result.description?.json : undefined;
        settle(
          got.ok
            ? { state: 'ready', ...(isDocJson(doc) ? { description: { doc } } : {}) }
            : { state: 'error' },
        );
      },
      () => {
        settle({ state: 'error' });
      },
    );
    return () => {
      stale = true;
    };
  }, [api, ref, online, reloads]);

  if (ref === undefined) return undefined;
  if (answer?.ref === ref && answer.reloads === reloads) return answer;
  return { state: online ? 'loading' : 'offline' };
}
