/**
 * @vitest-environment jsdom
 */
// SPEC-030 §3: "Show sub-issues" applies to the board; SPEC-020 §3.3: the count toggle.
import { DEFAULT_VIEW_STATE } from '@surface/domain';
import { SyncStoreProvider } from '@surface/sync-react';
import { act, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { AppContext } from '../src/app/context.js';
import { useBoardRows } from '../src/features/views/useBoardRows.js';
import { ENG, ENG_TODO } from './issue-list-fixtures.js';
import { IssueApp, issue, mountLists, type Mounted } from './issue-list-harness.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class NoResize {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver ??= NoResize;
window.scrollTo = () => undefined;
Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 600 });

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  localStorage.clear();
});

const scope = { kind: 'team', teamId: ENG } as const;

function Count({ showSubIssues }: { showSubIssues: boolean }) {
  // A new state object on every render would make the hook read again for ever.
  const state = useMemo(() => ({ ...DEFAULT_VIEW_STATE, showSubIssues }), [showSubIssues]);
  const rows = useBoardRows(scope, undefined, state);
  const count = rows?.board.columns.reduce((sum, column) => sum + column.count, 0) ?? -1;
  return <output>{count}</output>;
}

describe('the board', () => {
  it.each([
    [true, '2'],
    [false, '1'],
  ])('with show sub-issues %s holds %s cards', (showSubIssues, cards) => {
    const parent = issue({ number: 1, statusId: ENG_TODO });
    // A variable, not a literal in the list: `ListIssue` has no `parentId`.
    const child = { ...issue({ number: 2, statusId: ENG_TODO }), parentId: parent.id };
    const app = new IssueApp([parent, child]);
    const host = document.createElement('div');
    const root = createRoot(host);
    act(() => {
      root.render(
        <AppContext value={app}>
          <SyncStoreProvider store={app.store}>
            <Count showSubIssues={showSubIssues} />
          </SyncStoreProvider>
        </AppContext>,
      );
    });
    expect(host.textContent).toBe(cards);
    act(() => {
      root.unmount();
    });
  });
});

describe('a group header’s count', () => {
  it('switches to the estimate total where the team estimates', async () => {
    mounted = await mountLists(
      new IssueApp([issue({ number: 1, statusId: ENG_TODO, estimate: 3 })]),
      '/team/ENG/issues',
    );
    const toggle = () =>
      [...(mounted?.host.querySelectorAll('button') ?? [])].find((el) =>
        /Show (estimate sum|issue count)$/.test(el.getAttribute('aria-label') ?? ''),
      );
    expect(toggle()?.textContent).toBe('1');
    await act(async () => {
      toggle()?.click();
      await Promise.resolve();
    });
    expect(toggle()?.textContent).toBe('3 pts');
  });
});
