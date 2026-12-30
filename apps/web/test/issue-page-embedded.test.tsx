/**
 * @vitest-environment jsdom
 */
// SPEC-040 §7 (PLAN-040 S5): the issue page inside a split view's detail column.
import { Notification } from '@surface/domain/model';
import { act } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { LIST_SOURCE_STATE_KEY } from '../src/features/issues/focus-model.js';
import { READ_AFTER_MS } from '../src/features/inbox/use-read-on-open.js';
import { pickerRequests } from '../src/features/issues/pickers/picker-request.js';
import { countFilePicker, modShiftU } from './attachments-page.js';
import {
  FakeApp,
  ISSUE_A,
  ISSUE_B,
  installDomShims,
  issueRow,
  keydown,
  mountIssuePage,
  type Mounted,
} from './issue-fixtures.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeAll(installDomShims);

let mounted: Mounted | undefined;
afterEach(async () => {
  pickerRequests.close();
  await mounted?.unmount();
  mounted = undefined;
  vi.restoreAllMocks();
  vi.useRealTimers();
  Reflect.deleteProperty(document, 'visibilityState');
});

const ROW = '0192f0c1-7e5a-7b3c-9d4e-00000000f001';
/** The page's other write, `recent.record`, is not what these tests are about. */
const marks = (app: FakeApp) => app.dispatched.filter(({ op }) => op === 'notification.markRead');
const unreadApp = () =>
  new FakeApp({
    issues: [issueRow(ISSUE_A, 41)],
    rows: [
      [
        Notification,
        [
          {
            id: ROW,
            userId: 'u-ada',
            issueId: ISSUE_A,
            lastEventAt: '2026-01-01T00:00:00.000Z',
            readAt: null,
            snoozedUntil: null,
          },
        ],
      ],
    ],
  });

const open = async (ref: string) =>
  (mounted = await mountIssuePage({
    app: new FakeApp({ issues: [issueRow(ISSUE_A, 41)] }),
    ref,
    embedded: {},
  }));

describe('the embedded issue page', () => {
  it('has a link to the full page instead of the page header, and takes no focus', async () => {
    const page = await open('ENG-41');

    expect(page.host.querySelector('header')).toBeNull();
    expect(page.host.querySelector('a[href="/issue/ENG-41"]')?.textContent).toBe('ENG-41');
    expect(document.activeElement).toBe(document.body);
    expect(document.querySelector('input:focus, [contenteditable]:focus')).toBeNull();
  });

  it('keeps the issue keys, and leaves J and Esc to the list beside it', async () => {
    // Opened from a list that has a next issue, where J would step on the full page.
    const source = { href: '/team/ENG', routeKey: 'team:ENG', issueIds: [ISSUE_A, ISSUE_B] };
    const page = (mounted = await mountIssuePage({
      app: new FakeApp({ issues: [issueRow(ISSUE_A, 41), issueRow(ISSUE_B, 42)] }),
      ref: 'ENG-41',
      state: { [LIST_SOURCE_STATE_KEY]: source },
      embedded: {},
    }));
    const at = page.router.state.location.pathname;

    await keydown(document.body, 'j', { code: 'KeyJ' });
    await keydown(document.body, 'Escape');
    expect(page.router.state.location.pathname).toBe(at);

    await keydown(document.body, 's', { code: 'KeyS' });
    expect(pickerRequests.snapshot()).toMatchObject({ kind: 'status', issueId: ISSUE_A });
  });

  it('marks the Inbox row nowhere: the list beside it does that', async () => {
    vi.useFakeTimers();
    const app = unreadApp();
    mounted = await mountIssuePage({ app, ref: 'ENG-41', embedded: {} });

    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(marks(app)).toEqual([]);
  });

  it('attaches a file with the full page’s key', async () => {
    const picker = countFilePicker();
    await open('ENG-41');

    await keydown(document.body, 'U', modShiftU('other'));
    expect(picker.opened()).toBe(1);
  });
});

describe('the full issue page and the Inbox row', () => {
  it('marks the row read once the page has been open for a second', async () => {
    vi.useFakeTimers();
    const app = unreadApp();
    mounted = await mountIssuePage({ app, ref: 'ENG-41' });

    await act(() => vi.advanceTimersByTimeAsync(READ_AFTER_MS - 100));
    expect(marks(app)).toEqual([]);
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(marks(app).map(({ op, input }) => [op, input])).toEqual([
      ['notification.markRead', { notifications: [ROW], read: true }],
    ]);
  });

  it('marks nothing read in a hidden window until it is shown', async () => {
    vi.useFakeTimers();
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    const app = unreadApp();
    mounted = await mountIssuePage({ app, ref: 'ENG-41' });

    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(marks(app)).toEqual([]);

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
    await act(() => vi.advanceTimersByTimeAsync(READ_AFTER_MS));
    expect(marks(app).map(({ op }) => op)).toEqual(['notification.markRead']);
  });
});
