// The page's view of its `SearchSession`: none while offline or too short to ask, a new one for
// every new request (E2), asked again on reconnect (E15), on window focus and, at most once a
// second, when issues or comments of a followed team change (§4.4).
import { onReplicaReload } from '../../app/replica-reload.js';
import type { SyncStore } from '@surface/sync-client';
import { reaction } from 'mobx';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { PACKET_REFRESH_MS } from '../archive/archive-packets.js';
import { useSearchApi } from './search-api.js';
import {
  SearchSession,
  SERVER_MIN_LENGTH,
  type SearchRequest,
  type ServerState,
} from './search-server.js';

export interface ServerSearch {
  /** `off`: nothing to ask. `offline`: it runs when the connection returns. */
  readonly state: ServerState | { readonly status: 'off' } | { readonly status: 'offline' };
  readonly loadMore: () => void;
  readonly retry: () => void;
}

const OFF = { status: 'off' } as const;
const OFFLINE = { status: 'offline' } as const;
const never = () => () => undefined;

export function useServerSearch(
  request: SearchRequest | undefined,
  online: boolean,
  store: SyncStore | null,
  /** What makes it another search: the request with its relative dates unresolved. */
  identity: string,
): ServerSearch {
  const fetch = useSearchApi();
  const asks = request !== undefined && [...request.query].length >= SERVER_MIN_LENGTH;
  const json = asks ? JSON.stringify(request) : '';
  const key = asks ? identity : '';
  // A reloaded replica drops the results: access may have changed since they were answered.
  const [reloads, setReloads] = useState(0);
  useEffect(() => {
    if (store === null) return;
    return onReplicaReload(store, () => {
      setReloads((n) => n + 1);
    });
  }, [store]);
  const session = useMemo(
    () => (key === '' || !online ? null : new SearchSession(parse(json), fetch)),
    // A later `json` under the same key goes to the same session, below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key, online, fetch, reloads],
  );
  useEffect(() => {
    if (json !== '') session?.update(parse(json));
  }, [session, json]);

  useEffect(() => {
    if (session === null) return;
    session.start();
    let timer: number | undefined;
    const soon = () => {
      timer ??= window.setTimeout(() => {
        timer = undefined;
        session.refresh();
      }, PACKET_REFRESH_MS);
    };
    const focus = () => {
      session.refresh();
    };
    window.addEventListener('focus', focus);
    let seen = store?.recentPackets[0]?.id ?? 0;
    const stop =
      store === null
        ? undefined
        : reaction(
            () => store.recentPackets[0]?.id,
            () => {
              const fresh = store.recentPackets.filter((packet) => packet.id > seen);
              seen = store.recentPackets[0]?.id ?? seen;
              if (fresh.some((p) => p.model === 'Issue' || p.model === 'Comment')) soon();
            },
          );
    return () => {
      session.stop();
      stop?.();
      window.removeEventListener('focus', focus);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [session, store]);

  const state = useSyncExternalStore<ServerSearch['state']>(
    session?.subscribe ?? never,
    session?.getState ?? (() => (asks ? OFFLINE : OFF)),
  );
  return {
    state,
    loadMore: useCallback(() => session?.loadMore(), [session]),
    retry: useCallback(() => session?.retry(), [session]),
  };
}

/** The key is our own `JSON.stringify` of a request. */
const parse = (key: string): SearchRequest => JSON.parse(key) as SearchRequest;
