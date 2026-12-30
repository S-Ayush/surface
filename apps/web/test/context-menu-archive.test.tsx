/**
 * @vitest-environment jsdom
 */
// SPEC-022 §3.2 item 6, §3.7 and E23 on the mounted archive page: a selection of rows the replica
// doesn't hold is restored, deleted and copied from the menu and the keys.
import { overlayManager } from '@surface/ui';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppContext } from '../src/app/context.js';
import { ArchiveBulkBar } from '../src/features/archive/ArchiveBulkBar.js';
import { deleteIssues, deleteRequests } from '../src/features/issues/delete-flow.js';
import { focusMemory } from '../src/features/issues/focus-model.js';
import { summary } from './archive-fixtures.js';
import { IssueApp, type Mounted } from './issue-list-harness.js';
import { choose, menuItems, menus, mountWithMenu, rightClick, settle } from './menu-harness.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class NoResize {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver ??= NoResize;
window.scrollTo = () => undefined;
Element.prototype.scrollIntoView = () => undefined;
Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 600 });

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  deleteRequests.close();
  focusMemory.clear();
  localStorage.clear();
  overlayManager.clear();
  document.body.replaceChildren();
});

const at = '2026-11-10T10:00:00.000Z';
const first = summary(7, { archivedAt: at });
const second = summary(8, { archivedAt: at });

async function selected() {
  const app = new IssueApp([]);
  app.api.archived = [first, second];
  mounted = await mountWithMenu(app, '/team/ENG/archive');
  for (let i = 0; i < 5; i += 1) await settle();
  await act(async () => {
    await mounted?.commands().invoke('list:select-all');
  });
  const row = document.querySelector('[role="row"]');
  return { app, row: row as HTMLElement };
}

const invoke = (id: 'issue:restore' | 'issue:delete') =>
  settle(() => mounted?.commands().invoke(id));

describe('a selection on the archive page', () => {
  it('has Restore and Delete in its menu, and restores all of it', async () => {
    const { app, row } = await selected();
    await rightClick(row);
    expect(menuItems('Delete 2 issues…')).toHaveLength(1);
    // §3.11: Copy, Restore, Delete.
    const labels = [...(menus()[0]?.querySelectorAll('[role="menuitem"] [class*="label"]') ?? [])];
    expect(labels.map((l) => l.textContent)).toEqual([
      'Copy',
      'Restore 2 issues',
      'Delete 2 issues…',
    ]);
    await choose('Restore 2 issues');
    expect(app.dispatched).toEqual([
      { op: 'issue.bulkRestore', input: { issues: [first.id, second.id] } },
    ]);
  });

  it('copies the IDs of rows the replica doesn’t hold', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const { row } = await selected();
    await rightClick(row);
    await choose('Copy');
    await choose('Copy IDs');
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('ENG-7'));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('ENG-8'));
  });

  it('restores all of it with `#`, and asks to delete all of it with Mod+Backspace', async () => {
    const { app } = await selected();
    await invoke('issue:delete');
    expect(deleteRequests.snapshot()?.issues?.map((i) => i.identifier)).toEqual(['ENG-7', 'ENG-8']);
    deleteRequests.close();
    await invoke('issue:restore');
    expect(app.dispatched.map((call) => call.op)).toEqual(['issue.bulkRestore']);
  });

  it('refuses a delete confirmed after the connection dropped (D30)', async () => {
    const { app } = await selected();
    await invoke('issue:delete');
    const asked = deleteRequests.snapshot()?.issues ?? [];
    expect(asked).toHaveLength(2);
    // Offline the page swaps its rows for "Available when online"; the open dialog remains.
    await settle(() => app.setOnline(false));
    deleteIssues(app.store, asked);
    expect(app.dispatched).toEqual([]);
  });
});

describe('the archive selection bar offline (§3.7, D30)', () => {
  it.each([
    [true, ['Restore', 'Delete…']],
    [false, ['Restore']],
  ])('online %s offers %j', async (online, expected) => {
    const app = new IssueApp([]);
    app.setOnline(online);
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <AppContext value={app}>
          <ArchiveBulkBar
            subjects={[
              { id: first.id, identifier: 'ENG-7', title: 'Seven', lifecycle: 'archived' },
            ]}
            hasMore={false}
            onClear={() => undefined}
          />
        </AppContext>,
      );
      await Promise.resolve();
    });
    const labels = [...host.querySelectorAll('button')].map((b) => b.textContent);
    expect(labels.filter((l) => l === 'Restore' || l === 'Delete…')).toEqual(expected);
    act(() => {
      root.unmount();
    });
  });
});
