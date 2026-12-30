/**
 * @vitest-environment jsdom
 */
// Nothing private stays on screen after access to it ends (SPEC-045 E-6, permissions §5): an issue
// that leaves the viewer's sight, the tab title during a resync, and what the server answered for
// an issue the replica doesn't hold.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { observable, runInAction } from 'mobx';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { IssueApiContext } from '../src/features/issues/issue-api.js';
import { remoteRecordsFor } from '../src/features/inbox/remote-records.js';
import { useRemoteDescription } from '../src/features/issues/peek-remote.js';
import {
  AppProviders,
  FakeApp,
  inAct,
  installDomShims,
  ISSUE_A,
  issueRow,
  mountIssuePage,
  type Mounted,
} from './issue-fixtures.js';
import { lookedUpFor } from '../src/features/subscriptions/lookup.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The header's favorite star reads the sync hooks' store, which these page tests don't provide.
vi.mock('../src/features/favorites/FavoriteButton.js', () => ({ FavoriteButton: () => null }));
vi.mock('../src/features/comments/editor-host.js', () => import('./comment-editor-fake.js'));

beforeAll(installDomShims);

let page: Mounted | undefined;
afterEach(async () => {
  await page?.unmount();
  page = undefined;
});

const TITLE = 'Login page flickers';
const settle = () => inAct(() => undefined);
const never = () => new Promise<never>(() => undefined);
const shown = () => `${document.title} ${document.body.textContent}`;

async function open(get: () => Promise<unknown> = never) {
  const app = new FakeApp({ issues: [issueRow(ISSUE_A, 42)] });
  page = await mountIssuePage({ app, ref: 'ENG-42', api: { get: get as never } });
  await settle();
  expect(document.title).toContain(TITLE);
  return app;
}

describe('an issue that leaves the viewer’s sight while its team stays', () => {
  it.each([
    ['while the server is asked', never, 'online'],
    [
      'when the server fails',
      () => Promise.resolve({ ok: false, code: 'INTERNAL', message: 'Failed.' }),
      'online',
    ],
    ['offline', never, 'offline'],
  ])('shows nothing of it %s', async (_name, get, connection) => {
    const app = await open(get);
    await inAct(() => {
      app.connection.set(connection);
      app.removeIssue(ISSUE_A, 'D');
    });
    await settle();
    expect(shown()).not.toContain(TITLE);
  });

  it('shows nothing of it when a resync leaves it out and says nothing', async () => {
    const app = await open();
    await inAct(() => {
      app.removeIssue(ISSUE_A, null);
    });
    await settle();
    expect(shown()).not.toContain(TITLE);
  });

  it.each([
    ['archived', 'A' as const],
    ['deleted', 'U' as const],
  ])('keeps showing an %s issue while the server is asked', async (_name, packet) => {
    const app = await open();
    await inAct(() => {
      app.removeIssue(ISSUE_A, packet);
    });
    await settle();
    expect(shown()).toContain(TITLE);
  });

  it('keeps showing a row whose team is only unloaded', async () => {
    const app = await open();
    await inAct(() => {
      app.teamState.set('offline');
      app.connection.set('offline');
      app.removeIssue(ISSUE_A, null);
    });
    await settle();
    expect(shown()).toContain(TITLE);
  });
});

describe('a delete from this page', () => {
  // The real `issue.delete` removes the row optimistically, in the same step as it is queued, and
  // says nothing else.
  it.each([
    ['issue.delete', { issue: ISSUE_A }],
    ['issue.bulkDelete', { issues: [ISSUE_A] }],
  ])('keeps the page, Deleted, after %s', async (op, input) => {
    const app = await open();
    await inAct(() => {
      app.connection.set('offline');
      app.pending.push({ seq: 1000, op, input });
      app.removeIssue(ISSUE_A);
    });
    await settle();
    expect(shown()).toContain(TITLE);
    expect(shown()).toContain('Deleted');
  });
});

describe('a resync', () => {
  it('takes an issue archived while open off screen when the reload leaves it out', async () => {
    const app = await open();
    await inAct(() => {
      app.removeIssue(ISSUE_A, 'A');
    });
    await settle();
    expect(shown()).toContain(TITLE);
    await inAct(() => {
      app.connection.set('offline');
      app.status.set('loading');
    });
    await settle();
    await inAct(() => {
      app.status.set('ready');
    });
    await settle();
    expect(shown()).not.toContain(TITLE);
  });

  it('takes the issue’s title out of the tab title and the announcement', async () => {
    const app = await open();
    await inAct(() => {
      app.status.set('loading');
    });
    await settle();
    expect(shown()).not.toContain(TITLE);
  });
});

describe('the peek of an issue outside the replica', () => {
  it('drops the description the server gave when the replica is reloaded', async () => {
    const app = new FakeApp({ issues: [] });
    let answers = 0;
    const get = () => {
      answers += 1;
      if (answers > 1) return never();
      const json = { type: 'doc', content: [] };
      return Promise.resolve({ ok: true, result: { description: { json } } });
    };
    let seen: ReturnType<typeof useRemoteDescription>;
    function Probe() {
      seen = useRemoteDescription('ENG-42');
      return null;
    }
    const root = createRoot(document.createElement('div'));
    await act(async () => {
      root.render(
        <AppProviders app={app}>
          <IssueApiContext value={{ get: get as never }}>
            <Probe />
          </IssueApiContext>
        </AppProviders>,
      );
      await Promise.resolve();
    });
    await settle();
    expect(seen?.state).toBe('ready');
    await inAct(() => {
      app.status.set('loading');
    });
    await settle();
    expect(seen?.description).toBeUndefined();
    await inAct(() => {
      app.status.set('ready');
    });
    await settle();
    expect(seen?.description).toBeUndefined();
    expect(seen?.state).toBe('loading');
    expect(answers).toBe(2);
    act(() => {
      root.unmount();
    });
  });
});

describe('what the server said about issues the replica doesn’t hold', () => {
  const reloading = () => {
    const status = observable.box('ready');
    const store = {
      get status() {
        return status.get() as 'ready';
      },
    };
    const reload = () => {
      runInAction(() => {
        status.set('bootstrapping');
      });
    };
    return { store, reload };
  };

  it('is dropped from the followed issues’ lookup when the replica is reloaded', async () => {
    const { store, reload } = reloading();
    const cache = lookedUpFor(store);
    const issue = { id: 'one', title: TITLE };
    const lookup = () => Promise.resolve({ ok: true, result: { issues: [issue] } });
    await cache.load(['one'], { lookup: lookup as never });
    expect(cache.get('one')).toBeDefined();
    const round = cache.round;
    reload();
    expect(cache.get('one')).toBeUndefined();
    expect(cache.round).toBeGreaterThan(round);
  });

  it('is dropped from the Inbox’s records when the replica is reloaded', async () => {
    const { store, reload } = reloading();
    const cache = remoteRecordsFor(store);
    const list = () => Promise.resolve({ ok: true, result: { nodes: [] } });
    await cache.load([{ id: 'one', stamp: 'a' }] as never, { list: list as never });
    expect(cache.get('one')).toBeDefined();
    reload();
    expect(cache.get('one')).toBeUndefined();
  });
});
