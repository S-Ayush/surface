/**
 * @vitest-environment jsdom
 */
// A replica that is reloaded drops the titles `favorite.list` gave for issues not held: access may
// have changed (SPEC-045 E-6, permissions §5), also while nothing shows the favorites.
import { observable, runInAction } from 'mobx';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppModel } from '../src/app/AppModel.js';
import { AppContext } from '../src/app/context.js';
import {
  issueSummaries,
  refreshSummaries,
  useIssueSummaries,
} from '../src/features/favorites/favorite-source.js';

const post = vi.hoisted(() => vi.fn());
vi.mock('../src/features/files/operation.js', () => ({ postOperation: post }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const answer = {
  ok: true,
  result: { nodes: [{ id: 'f', summary: { issue: { identifier: 'SEC-1', title: 'Secret' } } }] },
};

/** Mounts the favorites' hook once and takes it away again, as leaving for Settings does. */
async function visited() {
  const status = observable.box('ready');
  const app = {
    store: {
      get status() {
        return status.get();
      },
    },
  } as unknown as AppModel;
  function Probe() {
    useIssueSummaries('f');
    return null;
  }
  const root = createRoot(document.createElement('div'));
  await act(async () => {
    root.render(
      <AppContext value={app}>
        <Probe />
      </AppContext>,
    );
    await Promise.resolve();
  });
  act(() => {
    root.unmount();
  });
  return () => {
    runInAction(() => {
      status.set('bootstrapping');
    });
  };
}

beforeEach(() => {
  post.mockReset();
  post.mockResolvedValue(answer);
});

describe('the titles of favorite issues the replica doesn’t hold', () => {
  it('are dropped when the replica is reloaded while the favorites aren’t shown', async () => {
    const reload = await visited();
    expect(issueSummaries()?.size).toBe(1);
    reload();
    expect(issueSummaries()).toBeNull();
  });

  it('aren’t written back by an answer still on its way at the reload', async () => {
    const reload = await visited();
    let land: (value: unknown) => void = () => undefined;
    post.mockReturnValue(
      new Promise((resolve) => {
        land = resolve;
      }),
    );
    const asked = refreshSummaries(['f']);
    reload();
    land(answer);
    await asked;
    expect(issueSummaries()).toBeNull();
  });
});
