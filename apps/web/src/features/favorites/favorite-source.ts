// Favorite issues the replica doesn't hold (SPEC-021 §3.7 item 6): their identifier and title come
// from one `favorite.list` call, asked again on window focus. A favorite the answer leaves out
// (deleted, or the viewer can't see it) stays hidden, and the two look the same.
import { onReplicaReload, useReplicaReloads } from '../../app/replica-reload.js';
import { Favorite, Issue } from '@surface/domain/model';
import { favoriteList } from '@surface/operations';
import type { SyncStore } from '@surface/sync-client';
import { useEffect, useState } from 'react';
import { useApp } from '../../app/context.js';
import { csrfFetch } from '../../app/http.js';
import { postOperation } from '../files/operation.js';

/** By favorite id. `null`: held favorites only, so far (not asked, or offline). */
export type IssueSummaries = ReadonlyMap<string, { identifier: string; title: string }> | null;

let latest: IssueSummaries = null;
let asked: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
/** Raised when the answer is forgotten, so one still on its way is dropped. */
let generation = 0;
/** The stores whose reloads forget the answer: it outlives the pages that show it. */
const watched = new WeakSet<SyncStore>();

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

/**
 * Asked about by the last answer and left out of it: the server says it can't be opened. A
 * favorite the answer never covered, or with no answer, may well open.
 */
export function leftOut(id: string): boolean {
  return latest !== null && asked.has(id) && !latest.has(id);
}

/** Asks about the not-held favorites `ids`. A failure forgets the last answer and its titles. */
export async function refreshSummaries(ids: readonly string[]): Promise<void> {
  const send = csrfFetch(
    (url, init) => fetch(url, init),
    () => document.cookie,
  );
  const started = generation;
  const answer = await postOperation(send, favoriteList, { limit: 100 }).catch(() => undefined);
  if (started !== generation) return;
  if (answer?.ok !== true) {
    latest = null;
    asked = new Set();
  } else {
    asked = new Set(ids);
    latest = new Map(
      answer.result.nodes.flatMap((node) =>
        node.summary.issue === undefined
          ? []
          : [[node.id, node.summary.issue] as [string, { identifier: string; title: string }]],
      ),
    );
  }
  for (const listener of listeners) listener();
}

/** Drops the last answer and its titles. */
function forgetSummaries(): void {
  generation += 1;
  latest = null;
  asked = new Set();
  for (const listener of listeners) listener();
}

/** `missing` is the not-held favorites' ids joined with commas: a change asks again. */
export function useIssueSummaries(missing: string): IssueSummaries {
  const { store } = useApp();
  useEffect(() => {
    if (!store || watched.has(store)) return;
    watched.add(store);
    onReplicaReload(store, forgetSummaries);
  }, [store]);
  const reloads = useReplicaReloads();
  const [summaries, setSummaries] = useState<IssueSummaries>(latest);
  useEffect(() => {
    const listener = () => {
      setSummaries(latest);
    };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);
  useEffect(() => {
    if (missing === '') return;
    const load = () => {
      if (navigator.onLine) void refreshSummaries(missing.split(','));
    };
    load();
    window.addEventListener('focus', load);
    return () => {
      window.removeEventListener('focus', load);
    };
  }, [missing, reloads]);
  return summaries;
}
