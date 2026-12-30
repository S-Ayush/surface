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
  /** The query `result` answers: it lags `text` by one trip to the worker. */
  readonly text: string;
  readonly result: SearchResult;
  readonly building: boolean;
}

/**
 * The local results for `text`, asked again when the index changes. The last answer stays while
 * the next is on its way, so the list doesn't flicker. `options` must be memoised.
 */
export function useSearch(text: string, options: SearchOptions): SearchAnswer {
  const service = useCurrentSearch();
  const version = useSyncExternalStore(
    service?.subscribe ?? subscribe,
    () => service?.version ?? 0,
  );
  const [answer, setAnswer] = useState<{ text: string; result: SearchResult }>({
    text: '',
    result: EMPTY_RESULT,
  });
  const asked = text.trim();
  useEffect(() => {
    if (service === null || asked === '') return;
    let stale = false;
    void service.query(asked, options).then((result) => {
      if (!stale) setAnswer({ text: asked, result });
    });
    return () => {
      stale = true;
    };
  }, [service, asked, options, version]);
  return {
    ...(asked === '' ? { text: '', result: EMPTY_RESULT } : answer),
    building: service?.building ?? false,
  };
}
