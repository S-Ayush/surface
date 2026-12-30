// `issue.search` over `POST /api/ops/:name`: a read, so it does not go through the mutation queue.
import { issueSearch } from '@surface/operations';
import { createContext, useContext } from 'react';
import { csrfFetch, type FetchLike } from '../../app/http.js';
import { postOperation } from '../files/operation.js';
import type { FetchSearch } from './search-server.js';

export function httpSearch(fetchFn: FetchLike, cookies: () => string): FetchSearch {
  const send = csrfFetch(fetchFn, cookies);
  return (request, page, signal) =>
    postOperation((url, init) => send(url, { ...init, signal }), issueSearch, {
      query: request.query,
      includeArchived: request.includeArchived,
      orderBy: request.orderBy,
      limit: 50,
      withTotal: page.withTotal,
      ...(request.filter === undefined ? {} : { filter: request.filter }),
      ...(page.cursor === undefined ? {} : { cursor: page.cursor }),
    });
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
