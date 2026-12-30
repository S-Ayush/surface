// @vitest-environment jsdom
// SPEC-022 AC-33: a comment on a read-only page keeps the commands that only read it. The menu is
// opened on the real timeline.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommandMenuProvider } from '../src/command-menu/CommandMenuProvider.js';
import { ME, THREAD, mountComments, type World } from './comment-harness.js';
import { ISSUE_A, issueRow } from './issue-fixtures.js';
import { menuItems, rightClick } from './menu-harness.js';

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
