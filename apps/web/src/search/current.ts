// The one search service of the open store, for whoever asks: the command menu and the Search
// page. SearchHost sets it while the shell has a ready store and clears it on sign-out.
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { SearchService } from './service.js';
import { EMPTY_RESULT, type SearchOptions, type SearchResult } from './types.js';

let current: SearchService | null = null;
const listeners = new Set<() => void>();

export function setCurrentSearch(next: SearchService | null): void {
  current = next;
  for (const listener of [...listeners]) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const useCurrentSearch = (): SearchService | null =>
  useSyncExternalStore(subscribe, () => current);

export interface SearchAnswer {
  /** The answer to the query asked, and never to an earlier one. */
  readonly result: SearchResult;
  /** The answer is on its way: an empty `result` doesn't mean nothing matches. */
  readonly pending: boolean;
  /** Rows are still being indexed (a first build, or after a resync), so some may be missing. */
  readonly incomplete: boolean;
  /** The worker failed twice, or can't be started. */
  readonly unavailable: boolean;
}

/** The local results for `text`, asked again when the index changes. `options` must be memoised. */
export function useSearch(text: string, options: SearchOptions): SearchAnswer {
  const service = useCurrentSearch();
  useSyncExternalStore(service?.subscribe ?? subscribe, () => service?.version ?? 0);
  const version = service?.version ?? 0;
  const [answer, setAnswer] = useState<{
    text: string;
    service: SearchService | null;
    result: SearchResult;
  }>({ text: '', service: null, result: EMPTY_RESULT });
  const asked = text.trim();
  useEffect(() => {
    if (service === null || asked === '') return;
    let stale = false;
    void service.query(asked, options).then((result) => {
      if (!stale) setAnswer({ text: asked, service, result });
    });
    return () => {
      stale = true;
    };
  }, [service, asked, options, version]);
  const answered = asked !== '' && answer.text === asked && answer.service === service;
  const unavailable = service?.unavailable ?? false;
  return {
    result: answered ? answer.result : EMPTY_RESULT,
    pending: asked !== '' && !answered && !unavailable,
    // No service while the replica is loading or resyncing.
    incomplete: service?.incomplete ?? true,
    unavailable,
  };
}
