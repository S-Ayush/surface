// What the Subscribed tab lists (SPEC-040 §7): the followed issues the replica holds, plus those
// only the server can describe.
import { isSubscribed } from '@surface/domain';
import { Issue, Subscription } from '@surface/domain/model';
import type { IssueSummary } from '@surface/operations';
import type { ReadonlyPool } from '@surface/sync-client';
import { useCallback, useEffect, useMemo } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { lookedUpFor, useLookupApi } from './lookup.js';
import { withRemote } from './remote-pool.js';

export interface Subscribed {
  readonly ids: ReadonlySet<string>;
  /** Adds the looked-up issues to the replica for the list and the board. */
  readonly source: (pool: ReadonlyPool) => ReadonlyPool;
  /** Some followed issues aren't known yet: asking, offline or failed. */
  readonly waiting: 'loading' | 'offline' | 'failed' | undefined;
  readonly retry: () => void;
}

/** `enabled` false (another tab): nothing is computed or asked. */
export function useSubscribed(enabled: boolean): Subscribed {
  const app = useApp();
  const api = useLookupApi();
  // One string, so only a change to the set re-renders.
  const state = useObserved(
    useCallback((): string => {
      const store = app.readyStore;
      const userId = app.session?.userId;
      if (!enabled || store === null || userId === undefined) return JSON.stringify(null);
      const { pool } = store;
      // One pass over the rows, then one over the issues (not a search per issue).
      const chosen = new Map(
        pool
          .all(Subscription)
          .filter((s) => s.userId === userId)
          .map((s) => [s.issueId, s]),
      );
      const local: string[] = [];
      for (const issue of pool.all(Issue)) {
        if (issue.deletedAt === null && isSubscribed(chosen.get(issue.id), issue, userId)) {
          local.push(issue.id);
        }
      }
      const away = [...chosen.values()]
        .filter((s) => s.active && pool.get(Issue, s.issueId) === undefined)
        .map((s) => s.issueId)
        .sort();
      const cache = lookedUpFor(store);
      return JSON.stringify({
        local: local.sort(),
        away,
        missing: cache.missing(away),
        unknown: away.some((id) => cache.get(id) === undefined),
        known: away.flatMap((id) => {
          const issue = cache.get(id);
          return issue === null || issue === undefined ? [] : [[id, issue.updatedAt]];
        }),
        failed: cache.failed,
        round: cache.round,
        online: store.connection === 'online',
      });
    }, [app, enabled]),
  );
  const read = useMemo(
    () =>
      JSON.parse(state) as {
        local: string[];
        away: string[];
        missing: string[];
        unknown: boolean;
        known: [string, string][];
        failed: boolean;
        round: number;
        online: boolean;
      } | null,
    [state],
  );
  const missing = read?.missing.join(',') ?? '';
  const online = read?.online === true;
  const round = read?.round;
  useEffect(() => {
    const store = app.readyStore;
    if (store === null || !online || missing === '') return;
    void lookedUpFor(store).load(missing.split(','), api);
  }, [app, api, online, missing, round]);
  const retry = useCallback(() => {
    const store = app.readyStore;
    if (store !== null) lookedUpFor(store).refresh();
  }, [app]);
  // Read again when the window comes back.
  useEffect(() => {
    if (!enabled) return;
    retry();
    window.addEventListener('focus', retry);
    return () => window.removeEventListener('focus', retry);
  }, [enabled, retry]);

  const known = JSON.stringify(read?.known ?? []);
  const local = read?.local.join(',') ?? '';
  return useMemo(() => {
    const cache = app.readyStore === null ? undefined : lookedUpFor(app.readyStore);
    const summaries: IssueSummary[] = (JSON.parse(known) as [string, string][]).flatMap(([id]) => {
      const issue = cache?.get(id);
      return issue === null || issue === undefined ? [] : [issue];
    });
    return {
      ids: new Set([...(local === '' ? [] : local.split(',')), ...summaries.map((s) => s.id)]),
      source: (pool: ReadonlyPool) => withRemote(pool, summaries),
      waiting:
        read?.unknown !== true
          ? undefined
          : !read.online
            ? ('offline' as const)
            : read.failed
              ? ('failed' as const)
              : ('loading' as const),
      retry,
    };
  }, [app, known, local, read?.unknown, read?.online, read?.failed, retry]);
}
