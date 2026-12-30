// The server step of the Search page (SPEC-023 §3.2 items 3 and 8, E2, E13, E15; PLAN-023 S17).
// The page shows the local results at once; 150 ms after the last change this asks `issue.search`
// and its answer replaces them. One `SearchSession` per request: a new query, order or filter
// stops the old one, so an answer can only ever belong to what is asked now.
import type { Filter } from '@surface/domain';
import type { SearchHit } from '@surface/operations';
import type { OperationAnswer } from '../files/operation.js';
import type { SearchOrder } from '../../search/types.js';

export const SERVER_DELAY_MS = 150;
export const SERVER_MIN_LENGTH = 2;
export const SERVER_PAGE = 50;
export const SERVER_MAX = 500;
export const UNREACHABLE_MESSAGE =
  'Search couldn’t reach the server. Showing issues on this device.';

export interface SearchRequest {
  readonly query: string;
  readonly includeArchived: boolean;
  readonly orderBy: SearchOrder;
  /** Already free of relative values (§3.2 item 6). */
  readonly filter?: Filter;
}

export interface SearchPageAnswer {
  readonly nodes: readonly SearchHit[];
  readonly pageInfo: { readonly hasNextPage: boolean; readonly endCursor: string | null };
  readonly totalCount?: number | undefined;
  readonly totalCountCapped?: boolean | undefined;
}

export type FetchSearch = (
  request: SearchRequest,
  page: { readonly cursor: string | undefined; readonly withTotal: boolean },
  signal: AbortSignal,
) => Promise<OperationAnswer<SearchPageAnswer>>;

export type ServerState =
  | { readonly status: 'waiting' }
  | { readonly status: 'error'; readonly message: string }
  | {
      readonly status: 'ready';
      readonly hits: readonly SearchHit[];
      readonly total: number | undefined;
      readonly capped: boolean;
      readonly hasMore: boolean;
      readonly loadingMore: boolean;
    };

const WAITING: ServerState = { status: 'waiting' };

export class SearchSession {
  readonly #request: SearchRequest;
  readonly #fetch: FetchSearch;
  readonly #listeners = new Set<() => void>();
  #state: ServerState = WAITING;
  #cursor: string | null = null;
  #abort = new AbortController();
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(request: SearchRequest, fetch: FetchSearch) {
    this.#request = request;
    this.#fetch = fetch;
  }

  getState = (): ServerState => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  start(delay: number = SERVER_DELAY_MS): void {
    this.stop();
    this.#timer = setTimeout(() => void this.#load(SERVER_PAGE), delay);
  }

  /** Aborts what is in flight; its answer changes nothing. */
  stop(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#abort.abort();
  }

  /** The list again from the start, as many rows as it shows. The rows stay until it answers. */
  refresh(): void {
    if (this.#state.status !== 'ready') return;
    void this.#load(Math.max(this.#state.hits.length, SERVER_PAGE));
  }

  retry(): void {
    this.#set(WAITING);
    void this.#load(SERVER_PAGE);
  }

  loadMore(): void {
    const state = this.#state;
    if (state.status !== 'ready' || state.loadingMore || !state.hasMore) return;
    this.#set({ ...state, loadingMore: true });
    void this.#load(state.hits.length + SERVER_PAGE, state.hits);
  }

  /** Fills the list up to `count` rows, after `from` when it continues one. */
  async #load(count: number, from?: readonly SearchHit[]): Promise<void> {
    this.#abort.abort();
    const abort = new AbortController();
    this.#abort = abort;
    const before = this.#state.status === 'ready' ? this.#state : undefined;
    const hits = [...(from ?? [])];
    const seen = new Set(hits.map((hit) => hit.issue.id));
    let cursor = from === undefined ? undefined : (this.#cursor ?? undefined);
    let total = from === undefined ? undefined : before?.total;
    let capped = from === undefined ? false : (before?.capped ?? false);
    let hasMore = true;
    while (hasMore && hits.length < Math.min(count, SERVER_MAX)) {
      const answer = await this.#fetch(
        this.#request,
        { cursor, withTotal: cursor === undefined },
        abort.signal,
      ).catch(() => undefined);
      if (abort.signal.aborted) return;
      if (answer?.ok !== true) {
        // A failed server step drops its rows: the page shows the local ones (E13).
        this.#set({
          status: 'error',
          message:
            answer === undefined || answer.code === 'UNREACHABLE'
              ? UNREACHABLE_MESSAGE
              : answer.message,
        });
        return;
      }
      const page = answer.result;
      for (const hit of page.nodes) {
        if (seen.has(hit.issue.id)) continue;
        seen.add(hit.issue.id);
        hits.push(hit);
      }
      total = page.totalCount ?? total;
      capped = page.totalCountCapped ?? capped;
      cursor = page.pageInfo.endCursor ?? undefined;
      hasMore = page.pageInfo.hasNextPage && cursor !== undefined;
    }
    this.#cursor = cursor ?? null;
    this.#set({ status: 'ready', hits, total, capped, hasMore, loadingMore: false });
  }

  #set(state: ServerState): void {
    this.#state = state;
    for (const listener of [...this.#listeners]) listener();
  }
}
