// @vitest-environment jsdom
// SPEC-040 AC-2, §4.2, §7 (PLAN-040 S7): what `Shift+S`, the menu entries and the bell send.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { AppContext } from '../src/app/context.js';
import { ActivityHeader } from '../src/features/subscriptions/ActivityHeader.js';
import { subscriptionPlan } from '../src/features/subscriptions/subscription.js';
import { IssueApp, issue } from './issue-list-harness.js';
import { ME } from './issue-list-fixtures.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mine = issue({ creatorId: ME });
const other = issue({ creatorId: 'u-bob', assigneeId: null });

let unmount: (() => void) | undefined;
afterEach(() => unmount?.());

describe('subscribing', () => {
  const pool = (app: IssueApp) => {
    const store = app.readyStore;
    if (store === null) throw new Error('no store');
    return store.pool;
  };

  it('subscribes all of a selection unless all already are', () => {
    const app = new IssueApp([mine, other]);
    expect(subscriptionPlan(pool(app), ME, [mine.id, other.id])).toEqual({
      subscribed: true,
      changes: [other.id],
    });
    expect(subscriptionPlan(pool(app), ME, [mine.id])).toEqual({
      subscribed: false,
      changes: [mine.id],
    });
    expect(subscriptionPlan(pool(app), ME, ['unheld'])).toBeUndefined();
  });

  it('offers the bell on the issue page, saying which way it goes', () => {
    const app = new IssueApp([other]);
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    act(() =>
      root.render(
        <AppContext value={app}>
          <ActivityHeader issueId={other.id} />
        </AppContext>,
      ),
    );
    unmount = () => {
      act(() => root.unmount());
      host.remove();
    };

    const bell = host.querySelector('button');
    expect(bell?.textContent).toBe('Subscribe');
    act(() => bell?.click());
    expect(app.dispatched).toEqual([
      { op: 'subscription.set', input: { issue: other.id, subscribed: true } },
    ]);
  });
});
