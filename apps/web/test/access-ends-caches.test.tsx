/**
 * @vitest-environment jsdom
 */
// What the server answered before the replica was reloaded is dropped everywhere it is held:
// mention chips, the search results and another member's profile rows (SPEC-045 E-6, permissions
// §5). The issue page's own answers are in `issue-readonly.test.tsx`.
import { PRODUCTION_MODELS } from '@surface/domain/model';
import type { SyncStore } from '@surface/sync-client';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
// The package exports no writable pool.
import { ObjectPool } from '../../../packages/sync-client/src/pool.js';
import { useMemberRows, type MemberRows } from '../src/features/directory/use-member-rows.js';
import { IssueApiContext } from '../src/features/issues/issue-api.js';
import { useServerContent, type ServerContent } from '../src/features/issues/server-issue.js';
import { LOOKUP_DELAY_MS, mentionResolverFor } from '../src/features/mentions/resolver.js';
import { SearchApiContext } from '../src/features/search/search-api.js';
import { SERVER_DELAY_MS } from '../src/features/search/search-server.js';
import { useServerSearch, type ServerSearch } from '../src/features/search/use-server-search.js';
import { AppProviders, FakeApp, inAct, installDomShims } from './issue-fixtures.js';
import { mentionPool } from './mention-fixtures.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const id = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const AT = '2026-12-01T00:00:00.000Z';
const SECRET = 'Rotate the keys';

let root: Root | undefined;
beforeAll(installDomShims);
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const wait = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

async function mount(app: FakeApp, children: ReactNode): Promise<void> {
  root = createRoot(document.createElement('div'));
  await inAct(() => {
    root?.render(<AppProviders app={app}>{children}</AppProviders>);
  });
}

describe('a replica reload', () => {
  it('drops the titles looked up for mention chips', async () => {
    vi.useFakeTimers();
    const issue = {
      id: id(50),
      identifier: 'OPS-7',
      title: SECRET,
      status: { id: id(90), name: 'Done', category: 'completed' },
      teamKey: 'OPS',
      priority: 0,
      assignee: null,
      labels: [],
      estimate: null,
      dueDate: null,
      createdAt: AT,
      updatedAt: AT,
      completedAt: null,
      archivedAt: null,
      deletedAt: null,
      deletedBy: null,
      url: 'http://x/issue/OPS-7',
      sortOrder: 'a0',
      teamId: id(10),
      creator: { id: id(2), name: 'Leo' },
      startedAt: null,
      canceledAt: null,
    };
    let answers = 0;
    vi.stubGlobal('fetch', () => {
      answers += 1;
      return answers > 1
        ? new Promise<never>(() => undefined)
        : Promise.resolve(Response.json({ ok: true, result: { issues: [issue] } }));
    });
    const app = new FakeApp({ issues: [] });
    const store = {
      pool: mentionPool(new ObjectPool(PRODUCTION_MODELS)),
      connection: 'online' as const,
      get status() {
        return app.status.get() as 'ready';
      },
    };
    const resolver = mentionResolverFor(store, id(1));
    const chip = () => resolver.view({ kind: 'issue', id: id(50) });
    chip();
    await wait(LOOKUP_DELAY_MS);
    expect(chip().label).toContain(SECRET);
    await inAct(() => {
      app.status.set('loading');
    });
    expect(chip().label).not.toContain(SECRET);
  });

  it('drops the content peeked for a read-only page that stays mounted', async () => {
    let peeks = 0;
    const rows = { Comment: [{ id: id(3), body: SECRET }] };
    const peek = () => {
      peeks += 1;
      return peeks > 1
        ? new Promise<never>(() => undefined)
        : Promise.resolve({ state: 'ready' as const, rows });
    };
    const app = new FakeApp({ issues: [] });
    let seen: ServerContent | undefined;
    function Probe() {
      seen = useServerContent(id(50), true, peek, 0);
      return null;
    }
    await mount(app, <Probe />);
    await inAct(() => undefined);
    expect(JSON.stringify(seen)).toContain(SECRET);
    await inAct(() => {
      app.status.set('loading');
    });
    expect(JSON.stringify(seen)).not.toContain(SECRET);
  });

  it('drops the search results', async () => {
    vi.useFakeTimers();
    let answers = 0;
    const search = () => {
      answers += 1;
      if (answers > 1) return new Promise<never>(() => undefined);
      const nodes = [{ issue: { id: id(50), title: SECRET } }];
      const pageInfo = { hasNextPage: false, endCursor: null };
      return Promise.resolve({ ok: true as const, result: { nodes, pageInfo } });
    };
    const app = new FakeApp({ issues: [] });
    let seen: ServerSearch | undefined;
    function Probe() {
      seen = useServerSearch(
        { query: 'keys', includeArchived: false, orderBy: 'relevance' },
        true,
        app.readyStore,
        'keys',
      );
      return null;
    }
    await mount(
      app,
      <SearchApiContext value={search as never}>
        <Probe />
      </SearchApiContext>,
    );
    await wait(SERVER_DELAY_MS);
    expect(JSON.stringify(seen?.state)).toContain(SECRET);
    await inAct(() => {
      app.status.set('loading');
    });
    await wait(SERVER_DELAY_MS);
    expect(JSON.stringify(seen?.state)).not.toContain(SECRET);
  });

  it('drops the rows of another member’s profile', async () => {
    let answers = 0;
    const list = () => {
      answers += 1;
      if (answers > 1) return new Promise<never>(() => undefined);
      const node = {
        id: id(50),
        identifier: 'ENG-7',
        teamId: id(10),
        title: SECRET,
        status: { id: id(90), name: 'Done', category: 'completed' },
        priority: 0,
        assignee: null,
        creator: { id: id(2), name: 'Leo' },
        labels: [],
        estimate: null,
        dueDate: null,
        archivedAt: null,
        deletedAt: null,
        createdAt: AT,
        updatedAt: AT,
      };
      const pageInfo = { hasNextPage: false, endCursor: null };
      return Promise.resolve({ ok: true, result: { nodes: [node], pageInfo } });
    };
    const app = new FakeApp({
      issues: [],
      statuses: [
        { id: id(90), teamId: id(10), name: 'Done', category: 'completed', color: 'blue' },
      ],
      teams: [{ id: id(10), key: 'ENG', name: 'Engineering' }],
    });
    let seen: MemberRows | undefined;
    function Probe() {
      seen = useMemberRows(id(2), 'created', false);
      return null;
    }
    await mount(
      app,
      <IssueApiContext value={{ list: list as never, get: (() => undefined) as never }}>
        <Probe />
      </IssueApiContext>,
    );
    await inAct(() => undefined);
    expect(JSON.stringify(seen)).toContain(SECRET);
    await inAct(() => {
      app.status.set('loading');
    });
    await inAct(() => {
      app.status.set('ready');
    });
    expect(JSON.stringify(seen)).not.toContain(SECRET);
  });
});
