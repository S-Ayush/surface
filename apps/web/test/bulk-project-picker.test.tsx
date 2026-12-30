/**
 * @vitest-environment jsdom
 */
// SPEC-022 §3.2 with SPEC-033 §3: project, then milestone, for a selection, on the mounted picker.
import { SyncStoreProvider } from '@surface/sync-react';
import { OverlayProvider } from '@surface/ui';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppContext } from '../src/app/context.js';
import { BulkPicker } from '../src/features/issues/pickers/BulkPickers.js';
import { ENG_TODO } from './issue-list-fixtures.js';
import { IssueApp, issue } from './issue-list-harness.js';
import { settle } from './menu-harness.js';

vi.mock('../src/features/issues/planning-choices.js', () => ({
  readPlanningChoices: () => ({ projects: [{ id: 'p-web', label: 'Website' }], cycles: [] }),
}));
vi.mock('../src/features/planning/planning-data.js', async (original) => ({
  ...(await original<object>()),
  milestoneOptions: () => [{ id: 'm1', label: 'Alpha' }],
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class NoResize {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver ??= NoResize;
Element.prototype.scrollIntoView = () => undefined;

let unmount: (() => void) | undefined;
afterEach(() => {
  unmount?.();
  unmount = undefined;
  document.body.replaceChildren();
});

// Variables, not literals: `ListIssue` has no project fields.
const inProject = {
  ...issue({ number: 1, statusId: ENG_TODO }),
  projectId: 'p-web',
  projectMilestoneId: 'm0',
};
const outside = {
  ...issue({ number: 2, statusId: ENG_TODO }),
  projectId: null,
  projectMilestoneId: null,
};

async function open() {
  const app = new IssueApp([inProject, outside]);
  const onClose = vi.fn();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const ids = [inProject.id, outside.id];
  await act(async () => {
    root.render(
      <AppContext value={app}>
        <SyncStoreProvider store={app.store}>
          <OverlayProvider>
            <BulkPicker kind="project" issueIds={ids} onClose={onClose} />
          </OverlayProvider>
        </SyncStoreProvider>
      </AppContext>,
    );
    await Promise.resolve();
  });
  unmount = () => {
    act(() => {
      root.unmount();
    });
  };
  return { app, onClose };
}

const choose = async (name: string) => {
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) =>
    o.textContent?.includes(name),
  );
  if (option === undefined) throw new Error(`No option ${name}`);
  await settle(() => option.click());
};

describe('the two-step project picker for a selection', () => {
  it('sends one change, and “No milestone” clears it for an issue already there', async () => {
    const { app } = await open();
    await choose('Website');
    expect(app.dispatched).toEqual([]);
    await choose('No milestone');
    expect(app.dispatched).toEqual([
      {
        op: 'issue.bulkUpdate',
        input: {
          updates: [
            { issue: inProject.id, milestone: null },
            { issue: outside.id, project: 'p-web' },
          ],
        },
      },
    ]);
  });

  it('sends the project alone, once, when the second step is left', async () => {
    const { app } = await open();
    await choose('Website');
    await settle(() => unmount?.());
    unmount = undefined;
    expect(app.dispatched).toEqual([
      { op: 'issue.bulkUpdate', input: { updates: [{ issue: outside.id, project: 'p-web' }] } },
    ]);
  });
});
