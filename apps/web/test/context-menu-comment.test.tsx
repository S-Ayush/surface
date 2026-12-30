// @vitest-environment jsdom
// SPEC-022 AC-33: a comment on a read-only page keeps the commands that only read it. The menu is
// opened on the real timeline.
import { runInAction } from 'mobx';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommandMenuProvider } from '../src/command-menu/CommandMenuProvider.js';
import { ME, THREAD, mountComments, type World } from './comment-harness.js';
import { ISSUE_A, issueRow } from './issue-fixtures.js';
import { menuItems, menus, rightClick, settle } from './menu-harness.js';

vi.mock('../src/features/comments/editor-host.js', () => import('./comment-editor-fake.js'));

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

let world: World | undefined;
afterEach(async () => {
  await world?.unmount();
  world = undefined;
  document.body.replaceChildren();
});

describe('a comment on an archived issue', () => {
  it('can still be copied and turned into an issue, but not changed', async () => {
    world = await mountComments({
      issue: issueRow(ISSUE_A, 42, { creatorId: ME, archivedAt: '2026-11-01T00:00:00.000Z' }),
      hosts: (app, store) => (
        <CommandMenuProvider actor={app.actor} store={store}>
          {null}
        </CommandMenuProvider>
      ),
    });
    const card = document.getElementById(`comment-${THREAD}`);
    expect(card).not.toBeNull();
    await rightClick(card as HTMLElement);
    expect(menuItems('Copy link to comment')).toHaveLength(1);
    expect(menuItems('Copy content as Markdown')).toHaveLength(1);
    expect(menuItems('New issue from comment…')).toHaveLength(1);
    expect(menuItems('Edit comment')).toHaveLength(0);
    expect(menuItems('Delete comment')).toHaveLength(0);
    expect(menuItems('Resolve thread')).toHaveLength(0);
  });
});

describe('a comment that leaves the replica with its menu open (AC-34, E32)', () => {
  it('closes the menu, and its author’s name leaves the page', async () => {
    world = await mountComments({
      hosts: (app, store) => (
        <CommandMenuProvider actor={app.actor} store={store}>
          {null}
        </CommandMenuProvider>
      ),
    });
    const card = document.getElementById(`comment-${THREAD}`) as HTMLElement;
    const name = card.getAttribute('aria-label') ?? '';
    await rightClick(card);
    expect(menus()[0]?.textContent).toContain('Comment by');
    const { comments } = world.server;
    await settle(() => {
      runInAction(() => {
        comments.replace(comments.filter(() => false));
      });
    });
    expect(menus()).toHaveLength(0);
    expect(document.body.innerHTML).not.toContain(name);
  });
});
