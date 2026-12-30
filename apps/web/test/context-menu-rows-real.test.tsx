/**
 * @vitest-environment jsdom
 */
// SPEC-022 AC-31 on the mounted pages whose components register the row commands (comment, draft,
// status, group): the table's commands in order, for a member and for an Admin.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommandMenuProvider } from '../src/command-menu/CommandMenuProvider.js';
import { WorkflowScreen } from '../src/features/statuses/WorkflowScreen.js';
import { THREAD, mountComments } from './comment-harness.js';
import { ComposerApp, draftRow, mountComposer } from './composer-harness.js';
import { ENG, EstimateApp } from './estimate-fixtures.js';
import { ENG_TODO } from './issue-list-fixtures.js';
import { IssueApp, issue } from './issue-list-harness.js';
import { pageTree } from './label-fixtures.js';
import { menus, mountWithMenu, rightClick, settle } from './menu-harness.js';

vi.mock('../src/features/comments/editor-host.js', () => import('./comment-editor-fake.js'));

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

let unmount: (() => unknown) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
  localStorage.clear();
  document.body.replaceChildren();
});

const labels = () =>
  [...(menus()[0]?.querySelectorAll('[role="menuitem"] [class*="label"]') ?? [])].map(
    (l) => l.textContent,
  );

const COMMENT = [
  'Add reaction…',
  'Resolve thread',
  'Copy link to comment',
  'Copy content as Markdown',
  'New issue from comment…',
];
// Name, role, and what differs between the roles: only an Admin may delete another's comment.
const ROLES = [
  ['member', COMMENT],
  ['admin', [...COMMENT, 'Delete comment']],
] as const;

describe.each(ROLES)('for a %s', (role, comment) => {
  it('a comment someone else wrote', async () => {
    const world = await mountComments({
      role,
      hosts: (app, store) => (
        <CommandMenuProvider actor={app.actor} store={store}>
          {null}
        </CommandMenuProvider>
      ),
    });
    unmount = () => world.unmount();
    await rightClick(document.getElementById(`comment-${THREAD}`) as HTMLElement);
    expect(labels()).toEqual(comment);
  });

  it('a draft', async () => {
    const app = new ComposerApp({
      drafts: [draftRow({ data: { title: 'Plan the launch' } })],
    });
    const mounted = await mountComposer(
      app,
      '/drafts',
      undefined,
      <CommandMenuProvider actor={app.actor} store={app.store}>
        {null}
      </CommandMenuProvider>,
    );
    unmount = () => mounted.unmount();
    await settle();
    await rightClick(document.querySelector('[data-context-target="draft"]') as HTMLElement);
    expect(labels()).toEqual(['Open draft', 'Discard draft']);
  });

  it('a status', async () => {
    const app = new EstimateApp([ENG], {}, role);
    const host = document.createElement('div');
    document.body.append(host);
    const tree = await pageTree(app, () => (
      <CommandMenuProvider actor={app.actor} store={app.store}>
        <WorkflowScreen params={{ key: 'ENG' }} />
      </CommandMenuProvider>
    ));
    const root = createRoot(host);
    await act(async () => {
      root.render(tree);
      await Promise.resolve();
    });
    unmount = () => act(() => root.unmount());
    const row = [...document.querySelectorAll<HTMLElement>('[data-context-target="status"]')].find(
      (element) => element.textContent?.includes('Todo'),
    );
    await rightClick(row as HTMLElement);
    expect(labels()).toEqual(['Edit status…', 'Make default', 'Delete status…']);
  });

  it('a group header', async () => {
    const app = new IssueApp([issue({ number: 1, statusId: ENG_TODO })]);
    app.role = role;
    const mounted = await mountWithMenu(app, '/team/ENG/issues');
    unmount = () => mounted.unmount();
    await settle();
    await rightClick(
      document.querySelector('[data-context-target="group"]') as HTMLElement,
    );
    expect(labels()).toEqual(['Select all in group', 'Collapse group', 'Collapse all groups']);
  });
});
