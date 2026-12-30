// @vitest-environment jsdom
// SPEC-040 AC-14, §7 (PLAN-040 S7): My issues → Subscribed lists every followed issue, those the
// device doesn't hold among them.
import type { IssueSummary } from '@surface/operations';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deleteRequests } from '../src/features/issues/delete-flow.js';
import { LookedUp, type LookupApi } from '../src/features/subscriptions/lookup.js';
import { IssueApp, issue, mountLists, type Mounted } from './issue-list-harness.js';
import { ME, uuid } from './issue-list-fixtures.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class NoResize {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver ??= NoResize;
window.scrollTo = () => undefined;

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  window.localStorage.clear();
});

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

const AWAY = uuid(900);
const summary = {
  id: AWAY,
  identifier: 'OPS-8',
  teamKey: 'OPS',
  teamId: uuid(901),
  title: 'Kept elsewhere',
  status: { id: uuid(902), name: 'Waiting', category: 'started' },
  priority: 0,
  assignee: null,
  creator: { id: 'u-bob', name: 'Bob' },
  labels: [],
  estimate: null,
  dueDate: null,
  sortOrder: 'a0',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  completedAt: null,
  startedAt: null,
  canceledAt: null,
  archivedAt: null,
  deletedAt: null,
} as unknown as IssueSummary;

const follow = (issueId: string, active: boolean) => ({
  id: `${issueId}-sub`,
  userId: ME,
  issueId,
  active,
});

describe('My issues → Subscribed', () => {
  const mine = issue({ title: 'Mine, followed', creatorId: ME });
  const muted = issue({ title: 'Mine, muted', creatorId: ME });
  const watched = issue({ title: 'Watched', creatorId: 'u-bob', assigneeId: null });
  const other = issue({ title: 'Not mine', creatorId: 'u-bob', assigneeId: null });

  it('lists what the person follows, on this device and elsewhere', async () => {
    const app = new IssueApp([mine, muted, watched, other]);
    app.subscriptions.push(follow(muted.id, false), follow(watched.id, true), follow(AWAY, true));
    const lookup = vi
      .fn<LookupApi['lookup']>()
      .mockResolvedValue({ ok: true, result: { issues: [summary] } });
    app.lookup = { lookup };
    mounted = await mountLists(app, '/my-issues/subscribed');
    await settle();

    const text = mounted.host.textContent;
    expect(text).toContain('Mine, followed');
    expect(text).toContain('Watched');
    expect(text).toContain('Kept elsewhere');
    expect(text).toContain('OPS-8');
    expect(text).not.toContain('Mine, muted');
    expect(text).not.toContain('Not mine');
    expect(lookup).toHaveBeenCalledWith([AWAY]);
  });

  it('says so when nothing is followed, and when the rest needs a connection', async () => {
    mounted = await mountLists(new IssueApp([other]), '/my-issues/subscribed');
    expect(mounted.host.textContent).toContain("You aren't subscribed to any issues");
    await mounted.unmount();

    const app = new IssueApp([watched]);
    app.subscriptions.push(follow(watched.id, true), follow(AWAY, true));
    app.setOnline(false);
    mounted = await mountLists(app, '/my-issues/subscribed');
    expect(mounted.host.textContent).toContain('Watched');
    expect(mounted.host.textContent).toContain('Some issues are available when online.');
  });

  it('asks in chunks of 100 and remembers an id it was not given', async () => {
    const asked: number[] = [];
    const cache = new LookedUp();
    const ids = Array.from({ length: 150 }, (_, i) => uuid(i + 1));
    await cache.load(ids, {
      lookup: (chunk) => {
        asked.push(chunk.length);
        return Promise.resolve({ ok: true, result: { issues: [] } });
      },
    });

    expect(asked).toEqual([100, 50]);
    expect(cache.get(ids[0] ?? '')).toBeNull();
    expect(cache.missing(ids)).toEqual([]);
    cache.refresh();
    expect(cache.missing(ids)).toHaveLength(150);
  });
});

describe('the other tabs', () => {
  it('don’t look up followed issues', async () => {
    const app = new IssueApp([issue({ assigneeId: ME, title: 'x' })]);
    app.subscriptions.push(follow(AWAY, true));
    const lookup = vi
      .fn<LookupApi['lookup']>()
      .mockResolvedValue({ ok: true, result: { issues: [] } });
    app.lookup = { lookup };
    mounted = await mountLists(app, '/my-issues');
    await settle();

    expect(lookup).not.toHaveBeenCalled();
  });

  it('asks again on Try again', async () => {
    const app = new IssueApp([issue({ creatorId: ME, title: 'x' })]);
    app.subscriptions.push(follow(AWAY, true));
    const lookup = vi
      .fn<LookupApi['lookup']>()
      .mockResolvedValue({ ok: false, code: 'X', message: 'no' } as never);
    app.lookup = { lookup };
    mounted = await mountLists(app, '/my-issues/subscribed');
    await settle();
    const calls = lookup.mock.calls.length;
    const button = [...mounted.host.querySelectorAll('button')].find(
      (b) => b.textContent === 'Try again',
    );
    await act(async () => {
      button?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(lookup.mock.calls.length).toBe(calls + 1);
  });
});

describe('a selection that holds an issue this device lacks', () => {
  async function selectBoth() {
    const app = new IssueApp([issue({ creatorId: ME, title: 'Held' })]);
    app.subscriptions.push(follow(AWAY, true));
    app.lookup = {
      lookup: () => Promise.resolve({ ok: true, result: { issues: [summary] } }),
    };
    mounted = await mountLists(app, '/my-issues/subscribed');
    await settle();
    const press = (key: string, init: KeyboardEventInit = {}) =>
      act(async () => {
        (document.activeElement ?? document.body).dispatchEvent(
          new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
        );
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    await press('a', { ctrlKey: true, code: 'KeyA' });
    expect(document.body.textContent).toContain('2 selected');
    // The issue keys are live with a row focused, not the group header.
    await act(async () => {
      mounted?.host.querySelector<HTMLElement>('[role="row"]:not([aria-expanded])')?.focus();
      await Promise.resolve();
    });
    return { app, press };
  }

  it('unsubscribes all of them with Shift+S', async () => {
    const { app, press } = await selectBoth();
    await press('S', { shiftKey: true, code: 'KeyS' });

    const sent = app.dispatched.filter(({ op }) => op === 'subscription.set');
    expect(sent).toHaveLength(2);
    expect(sent.map(({ input }) => input)).toContainEqual({ issue: AWAY, subscribed: false });
  });

  it('deletes the ones it holds and says how many it skipped', async () => {
    const { press } = await selectBoth();
    await press('Backspace', { ctrlKey: true, code: 'Backspace' });

    expect(deleteRequests.snapshot()?.issues).toHaveLength(1);
    expect(document.body.textContent).toContain('1 of 2 issues skipped: not on this device');
    deleteRequests.close();
  });

  it('says what a bulk change skipped, and why', async () => {
    const { press } = await selectBoth();
    await press('i', { code: 'KeyI' });

    expect(document.body.textContent).toContain('1 of 2 issues skipped: not on this device');
  });
});
