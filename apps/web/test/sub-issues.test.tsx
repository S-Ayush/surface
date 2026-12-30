/**
 * @vitest-environment jsdom
 */
// SPEC-030 §3: the sub-issue composer (pills on every pasted line, refusals keep the text, focus
// comes back) and the project-then-milestone picker (SPEC-033 §3). The replica and store are fakes.
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { issueBulkCreate } from '@surface/operations';
import { OverlayProvider, TooltipProvider } from '@surface/ui';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppContext } from '../src/app/context.js';
import { ProjectSteps } from '../src/features/issues/ProjectSteps.js';
import { SubIssues } from '../src/features/planning/SubIssues.js';
import { installDomShims } from './issue-fixtures.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
installDomShims();
Element.prototype.scrollIntoView = () => undefined;

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
});

async function mount(node: React.ReactNode): Promise<void> {
  const host = document.body.appendChild(document.createElement('div'));
  const router = createRouter({
    routeTree: createRootRoute({ component: () => node }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  await act(async () => {
    await router.load();
    root = createRoot(host);
    root.render(
      <OverlayProvider>
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </OverlayProvider>,
    );
  });
}

const settle = () => act(() => new Promise<void>((done) => queueMicrotask(done)));
const button = (name: string) =>
  [...document.querySelectorAll('button')].find(
    (b) => b.textContent?.trim().startsWith(name) === true || b.getAttribute('aria-label') === name,
  )!;
const titleField = () =>
  document.querySelector<HTMLInputElement>('[aria-label="New sub-issue title"]');

async function click(element: HTMLElement): Promise<void> {
  await act(() => {
    element.click();
    return Promise.resolve();
  });
}
async function press(target: Element, key: string): Promise<void> {
  await act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    return Promise.resolve();
  });
}
async function type(field: HTMLInputElement | HTMLTextAreaElement, text: string): Promise<void> {
  const proto = Object.getPrototypeOf(field) as object;
  const value = Object.getOwnPropertyDescriptor(proto, 'value');
  await act(() => {
    value?.set?.call(field, text);
    field.dispatchEvent(new Event('input', { bubbles: true }));
    return Promise.resolve();
  });
}
async function paste(field: HTMLElement, text: string): Promise<void> {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { getData: () => text } });
  await act(() => {
    field.dispatchEvent(event);
    return Promise.resolve();
  });
}
const submit = () =>
  act(() => {
    document.querySelector('form')?.requestSubmit();
    return Promise.resolve();
  });

const TEAM = '0192f0c1-7e5a-7b3c-9d4e-0000000000e1';
const PARENT = '0192f0c1-7e5a-7b3c-9d4e-0000000000b1';
const STATUS = '0192f0c1-7e5a-7b3c-9d4e-0000000000c1';
const PROJECT = '0192f0c1-7e5a-7b3c-9d4e-0000000000d1';

async function composer(outcome: 'confirmed' | 'rejected') {
  const tables: Record<string, Record<string, unknown>[]> = {
    Team: [{ id: TEAM, key: 'ENG', name: 'Engineering', defaultStatusId: STATUS }],
    WorkflowStatus: [
      { id: STATUS, teamId: TEAM, name: 'Todo', category: 'unstarted', position: 'a' },
    ],
    Issue: [{ id: PARENT, teamId: TEAM, parentId: null, priority: 2, projectId: PROJECT }],
    Project: [{ id: PROJECT, name: 'Checkout', sortOrder: 'a', deletedAt: null, archivedAt: null }],
  };
  const rows = (model: { name: string }) => tables[model.name] ?? [];
  const dispatch = vi.fn(() =>
    Promise.resolve(
      outcome === 'confirmed'
        ? { status: 'confirmed' }
        : { status: 'rejected', error: { code: 'CONFLICT', message: 'That parent was deleted.' } },
    ),
  );
  const store = {
    connection: 'online',
    dispatch,
    pool: {
      all: (model: { name: string }) => [...rows(model)],
      get: (model: { name: string }, id: string) => rows(model).find((r) => r['id'] === id),
      findBy: () => [],
    },
  };
  const app = { store, readyStore: store, session: { userId: 'me' } };
  await mount(
    <AppContext value={app as never}>
      <SubIssues issueId={PARENT} teamId={TEAM} />
    </AppContext>,
  );
  await click(button('Add sub-issues'));
  return { dispatch };
}

const inputs = (dispatch: { mock: { calls: unknown[][] } }) =>
  dispatch.mock.calls.map((call) => call[1] as Record<string, unknown>);

describe('the sub-issue composer', () => {
  it('sends the shown priority and project, and "No project" as null', async () => {
    const { dispatch } = await composer('confirmed');
    await type(titleField()!, 'One');
    await submit();
    expect(inputs(dispatch)[0]).toMatchObject({ title: 'One', priority: 2 });
    await click(button('Project: Checkout, change'));
    await click(
      [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (o) => o.textContent?.includes('No project') === true,
      )!,
    );
    await type(titleField()!, 'Two');
    await submit();
    expect(inputs(dispatch)[1]).toMatchObject({ title: 'Two', project: null });
  });

  it('gives the title back when the create is refused', async () => {
    await composer('rejected');
    await type(titleField()!, 'Keep me');
    await submit();
    await settle();
    expect(titleField()?.value).toBe('Keep me');
  });

  it('applies the pills to every pasted line, and keeps them until the server accepts', async () => {
    const { dispatch } = await composer('rejected');
    await paste(titleField()!, '- a\n- b');
    await click(button('Create sub-issues'));
    await settle();
    expect(inputs(dispatch)[0]).toMatchObject({ titles: ['a', 'b'], priority: 2, parent: PARENT });
    expect(document.querySelector('textarea')?.value).toBe('- a\n- b');
    expect(document.body.textContent).toContain('That parent was deleted.');
  });

  it('names every pasted sub-issue, so one undo deletes them all', async () => {
    const { dispatch } = await composer('confirmed');
    await paste(titleField()!, 'One\nTwo');
    await click(button('Create sub-issues'));
    await settle();
    const input = issueBulkCreate.input.parse(inputs(dispatch)[0]);
    expect(new Set(input.ids).size).toBe(2);
    const read = { get: () => undefined, find: () => [], neighbour: () => undefined };
    expect(issueBulkCreate.inverse?.(input, read)).toEqual([
      { op: 'issue.bulkDelete', input: { issues: input.ids } },
    ]);
  });

  it('says what is wrong with more than 50 lines and keeps the text', async () => {
    const { dispatch } = await composer('confirmed');
    const text = Array.from({ length: 51 }, (_, i) => `line ${String(i)}`).join('\n');
    await paste(titleField()!, text);
    expect(document.body.textContent).toContain('Create up to 50 issues at a time.');
    await click(button('Create sub-issues'));
    expect(dispatch).not.toHaveBeenCalled();
    expect(document.querySelector('textarea')?.value).toBe(text);
  });

  it('returns focus to the button that opened it, and keeps a typed title', async () => {
    await composer('confirmed');
    await type(titleField()!, 'Half typed');
    await press(titleField()!, 'Escape');
    expect(document.activeElement?.textContent).toContain('Add sub-issues');
    await click(button('Add sub-issues'));
    expect(titleField()?.value).toBe('Half typed');
  });
});

describe('ProjectSteps', () => {
  const open = async () => {
    const onProject = vi.fn();
    const onMilestone = vi.fn();
    const onClose = vi.fn();
    await mount(
      <ProjectSteps
        projects={[
          { id: 'with', label: 'With milestones' },
          { id: 'without', label: 'Without' },
        ]}
        value={null}
        milestonesOf={(id) => (id === 'with' ? [{ id: 'm1', label: 'Alpha' }] : [])}
        onProject={onProject}
        onMilestone={onMilestone}
        onClose={onClose}
      />,
    );
    return { onProject, onMilestone, onClose };
  };
  const option = (name: string) =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (o) => o.textContent?.includes(name) === true,
    )!;

  it('offers the milestones after a project that has some, then closes', async () => {
    const { onProject, onMilestone, onClose } = await open();
    await click(option('With milestones'));
    expect(onProject).toHaveBeenCalledWith('with');
    expect(onClose).not.toHaveBeenCalled();
    await click(option('Alpha'));
    expect(onMilestone).toHaveBeenCalledWith('m1');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes at once for a project without milestones', async () => {
    const { onClose } = await open();
    await click(option('Without'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
