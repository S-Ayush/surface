// Favorite issues the replica doesn't hold (SPEC-021 §3.7 item 6): their identifier and title come
// from one `favorite.list` call, asked again on window focus. A favorite the answer leaves out
// (deleted, or the viewer can't see it) stays hidden, and the two look the same.
import { Favorite, Issue } from '@surface/domain/model';
import { favoriteList } from '@surface/operations';
import type { SyncStore } from '@surface/sync-client';
import { useEffect, useState } from 'react';
import { csrfFetch } from '../../app/http.js';
import { postOperation } from '../files/operation.js';

/** By favorite id. `null`: held favorites only, so far (not asked, or offline). */
export type IssueSummaries = ReadonlyMap<string, { identifier: string; title: string }> | null;

let latest: IssueSummaries = null;

/** The last answer, for places that can't call a hook (the cap's toast, "Open favorite…"). */
export const issueSummaries = (): IssueSummaries => latest;

export function notHeldIssueFavorites(pool: SyncStore['pool'], me: string): string[] {
  return pool
    .all(Favorite)
    .filter(
      (row) =>
        row.userId === me &&
        row.target === 'issue' &&
        row.issueId !== null &&
        pool.get(Issue, row.issueId) === undefined,
    )
    .map((row) => row.id)
    .sort();
}

/** `missing` is the not-held favorites' ids joined with commas: a change asks again. */
export function useIssueSummaries(missing: string): IssueSummaries {
  const [summaries, setSummaries] = useState<IssueSummaries>(latest);
  useEffect(() => {
    if (missing === '') return;
    let cancelled = false;
    const load = () => {
      if (!navigator.onLine) return;
      const send = csrfFetch(
        (url, init) => fetch(url, init),
        () => document.cookie,
      );
      void postOperation(send, favoriteList, { limit: 100 }).then((answer) => {
        if (cancelled || !answer.ok) return;
        latest = new Map(
          answer.result.nodes.flatMap((node) =>
            node.summary.issue === undefined
              ? []
              : [[node.id, node.summary.issue] as [string, { identifier: string; title: string }]],
          ),
        );
        setSummaries(latest);
      });
    };
    load();
    window.addEventListener('focus', load);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', load);
    };
  }, [missing]);
  return summaries;
}
