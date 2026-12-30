// PLAN-023 S17: the server step's session (E1, E2, E12, E13) and the rows it makes (E3, E5).
import { Issue, Team, WorkflowStatus } from '@surface/domain/model';
import type { SearchHit } from '@surface/operations';
import type { ReadonlyPool } from '@surface/sync-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { serverRow } from '../src/features/search/search-rows.js';
import {
  SearchSession,
  SERVER_DELAY_MS,
  UNREACHABLE_MESSAGE,
  type FetchSearch,
  type SearchPageAnswer,
  type SearchRequest,
} from '../src/features/search/search-server.js';

const REQUEST: SearchRequest = { query: 'login', includeArchived: true, orderBy: 'relevance' };

const hit = (id: string, over: Partial<SearchHit> = {}, title = `Login ${id}`): SearchHit => ({
  issue: {
    id,
    identifier: `ENG-${id}`,
    teamKey: 'ENG',
    title,
    status: { id: 's', name: 'Todo', category: 'unstarted' },
    priority: 0,
    assignee: null,
    labels: [],
    estimate: null,
    dueDate: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    completedAt: null,
    archivedAt: null,
    deletedAt: null,
    deletedBy: null,
    url: `/issue/ENG-${id}`,
    sortOrder: 'a0',
    teamId: 't',
    creator: { id: 'u', name: 'Ada' },
    startedAt: null,
    canceledAt: null,
  },
  matchedIn: 'title',
  snippet: null,
  comment: null,
  titleHighlights: [[0, 5]],
  ...over,
});

const page = (ids: string[], endCursor: string | null, total?: number): SearchPageAnswer => ({
  nodes: ids.map((id) => hit(id)),
  pageInfo: { hasNextPage: endCursor !== null, endCursor },
  ...(total === undefined ? {} : { totalCount: total, totalCountCapped: false }),
});
const ok = (result: SearchPageAnswer) => Promise.resolve({ ok: true as const, result });
const ids = (session: SearchSession) => {
  const state = session.getState();
  return state.status === 'ready' ? state.hits.map((h) => h.issue.id) : state.status;
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('one search session', () => {
  it('asks once, after the pause', async () => {
    const fetch = vi.fn<FetchSearch>(() => ok(page(['1'], null, 1)));
    const session = new SearchSession(REQUEST, fetch);
    session.start();
    await vi.advanceTimersByTimeAsync(SERVER_DELAY_MS - 1);
    expect(fetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledOnce();
    expect(session.getState()).toMatchObject({ status: 'ready', total: 1, hasMore: false });
  });

  it('drops the answer of a stopped session and aborts its request (E2)', async () => {
    let answer: ((value: Awaited<ReturnType<FetchSearch>>) => void) | undefined;
    let signal: AbortSignal | undefined;
    const session = new SearchSession(REQUEST, (_request, _page, s) => {
      signal = s;
      return new Promise((resolve) => {
        answer = resolve;
      });
    });
    session.start();
    await vi.advanceTimersByTimeAsync(SERVER_DELAY_MS);
    session.stop();
    answer?.({ ok: true, result: page(['late'], null) });
    await vi.advanceTimersByTimeAsync(0);
    expect(signal?.aborted).toBe(true);
    expect(ids(session)).toBe('waiting');
  });

  it('adds pages, one row per issue, and keeps the first total (E1)', async () => {
    const pages: Record<string, SearchPageAnswer> = {
      first: page(
        Array.from({ length: 50 }, (_, i) => String(i)),
        'next',
        52,
      ),
      next: page(['49', '50', '51'], null),
    };
    const session = new SearchSession(REQUEST, (_request, { cursor }) =>
      ok(pages[cursor ?? 'first'] ?? page([], null)),
    );
    session.start();
    await vi.advanceTimersByTimeAsync(SERVER_DELAY_MS);
    session.loadMore();
    await vi.advanceTimersByTimeAsync(0);
    expect(ids(session)).toHaveLength(52);
    expect(session.getState()).toMatchObject({ total: 52, hasMore: false, loadingMore: false });
  });

  it('drops its rows when the server fails, and asks again on retry (E13)', async () => {
    let failing = true;
    const session = new SearchSession(REQUEST, () =>
      failing
        ? Promise.resolve({ ok: false, code: 'UNREACHABLE', message: 'x' })
        : ok(page(['1'], null)),
    );
    session.start();
    await vi.advanceTimersByTimeAsync(SERVER_DELAY_MS);
    expect(session.getState()).toEqual({ status: 'error', message: UNREACHABLE_MESSAGE });
    failing = false;
    session.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(ids(session)).toEqual(['1']);
  });
});

describe('a server row', () => {
  const pool = (held: string | undefined, team = true): ReadonlyPool => {
    const rows = new Map<unknown, unknown>([
      [Team, team ? { id: 't', key: 'ENG', $archived: false } : undefined],
      [WorkflowStatus, { id: 's', category: 'unstarted', color: 'gray' }],
      [
        Issue,
        held === undefined
          ? undefined
          : {
              id: '1',
              number: 1,
              title: held,
              teamId: 't',
              statusId: 's',
              priority: 0,
              assigneeId: null,
              deletedAt: null,
              $archived: false,
              updatedAt: '2026-01-01T00:00:00.000Z',
            },
      ],
    ]);
    return { get: (model: unknown) => rows.get(model) } as unknown as ReadonlyPool;
  };
  const row = (p: ReadonlyPool, h = hit('1')) => serverRow({ pool: p, labelTeamKey: undefined }, h);

  it('keeps the server highlights only while the title is the one it matched (E3)', () => {
    expect(row(pool('Login 1'))).toMatchObject({ held: true, ranges: [[0, 5]] });
    expect(row(pool('Renamed'))).toMatchObject({ title: 'Renamed', ranges: [] });
    expect(row(pool(undefined))).toMatchObject({ held: false, title: 'Login 1' });
  });

  it('is gone with its team (E5)', () => {
    expect(row(pool(undefined, false))).toBeUndefined();
  });

  it('links a comment match to the comment and says who wrote it', () => {
    const found = hit('1', {
      matchedIn: 'comment',
      comment: { id: 'c', author: { id: 'u', name: 'Ada' } },
      snippet: { text: 'the login fails', highlights: [[4, 9]] },
    });
    expect(row(pool(undefined), found)).toMatchObject({
      path: '/issue/ENG-1#comment-c',
      snippet: { from: 'Comment by Ada', text: 'the login fails' },
    });
  });
});
