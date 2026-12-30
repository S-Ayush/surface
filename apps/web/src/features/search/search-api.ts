// `issue.search` over `POST /api/ops/:name`: a read, so it does not go through the mutation queue.
import { issueSearch, SEARCH_TIMEOUT_MESSAGE } from '@surface/operations';
import { createContext, useContext } from 'react';
import { z } from 'zod';
import { csrfFetch, type FetchLike } from '../../app/http.js';
import { postOperation } from '../files/operation.js';
import type { FetchSearch } from './search-server.js';

export function httpSearch(fetchFn: FetchLike, cookies: () => string): FetchSearch {
  const send = csrfFetch(fetchFn, cookies);
  return async (request, page, signal) => {
    // A server failure's message is never shown, except the one that says what to do (E13).
    let timedOut = false;
    const answer = await postOperation(
      async (url, init) => {
        const response = await send(url, { ...init, signal });
        if (response.status >= 500) timedOut = await isTimeout(response.clone());
        return response;
      },
      issueSearch,
      {
        query: request.query,
        includeArchived: request.includeArchived,
        orderBy: request.orderBy,
        limit: 50,
        withTotal: page.withTotal,
        ...(request.filter === undefined ? {} : { filter: request.filter }),
        ...(page.cursor === undefined ? {} : { cursor: page.cursor }),
      },
    );
    return timedOut ? { ok: false, code: 'INTERNAL', message: SEARCH_TIMEOUT_MESSAGE } : answer;
  };
}

const Timeout = z.object({ error: z.object({ message: z.literal(SEARCH_TIMEOUT_MESSAGE) }) });

async function isTimeout(response: Response): Promise<boolean> {
  const body: unknown = await response.json().catch(() => undefined);
  return Timeout.safeParse(body).success;
}

/** Tests provide a fake; without one the browser's `fetch` is used. */
export const SearchApiContext = createContext<FetchSearch | null>(null);

let cached: FetchSearch | undefined;
const browserSearch: FetchSearch = (request, page, signal) =>
  (cached ??= httpSearch(
    (url, init) => window.fetch(url, init),
    () => document.cookie,
  ))(request, page, signal);

export function useSearchApi(): FetchSearch {
  return useContext(SearchApiContext) ?? browserSearch;
}
