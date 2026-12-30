// The seam for the server step (SPEC-023 §3.2 item 3, PLAN-023 S17). The page shows the local
// results at once; when `serverSearch` is set, it asks it after 150 ms without typing and shows
// its answer instead, keeping local rows the server can't know yet (a pending mutation).
import { useEffect, useState } from 'react';
import type { Entity } from '../../command-menu/entity.js';
import type { SearchOrder } from '../../search/types.js';

export const SERVER_DELAY_MS = 150;
export const SERVER_MIN_LENGTH = 2;

export interface ServerSearchRequest {
  readonly query: string;
  readonly includeArchived: boolean;
  readonly order: SearchOrder;
  readonly signal: AbortSignal;
}

/** A row from the server: an issue the replica may not hold, with where it matched. */
export type ServerHit = Entity & { readonly snippet?: string };

export type ServerSearch = (request: ServerSearchRequest) => Promise<readonly ServerHit[]>;

/** `issue.search` plugs in here (S17). */
export const serverSearch: ServerSearch | null = null;

/** The server's list, with the local rows it can't know yet in front. */
export function mergeServerResults(
  local: readonly ServerHit[],
  server: readonly ServerHit[],
  isPending: (id: string) => boolean,
): ServerHit[] {
  const known = new Set(server.map((hit) => hit.id));
  return [...local.filter((hit) => !known.has(hit.id) && isPending(hit.id)), ...server];
}

/** The server's answer for this query, or undefined while the local results stand. */
export function useServerSearch(
  query: string,
  includeArchived: boolean,
  order: SearchOrder,
  search: ServerSearch | null = serverSearch,
): readonly ServerHit[] | undefined {
  const [answer, setAnswer] = useState<{ query: string; hits: readonly ServerHit[] }>();
  const asked = query.trim();
  useEffect(() => {
    if (search === null || asked.length < SERVER_MIN_LENGTH) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      search({ query: asked, includeArchived, order, signal: abort.signal }).then(
        (hits) => {
          if (!abort.signal.aborted) setAnswer({ query: asked, hits });
        },
        // A failed server step leaves the local results.
        () => undefined,
      );
    }, SERVER_DELAY_MS);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [asked, includeArchived, order, search]);
  return answer?.query === asked ? answer.hits : undefined;
}
