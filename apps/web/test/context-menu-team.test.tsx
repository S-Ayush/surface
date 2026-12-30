/**
 * @vitest-environment jsdom
 */
// "Remove member…" from a team's context menu: the person chosen, by id, and only after a yes.
import { afterEach, describe, expect, it } from 'vitest';
import { rowTargetProps } from '../src/features/context-menu/row-commands.js';
import { RemoveMemberDialog } from '../src/features/teams/RemoveMemberDialog.js';
import { ENG } from './issue-list-fixtures.js';
import { IssueApp, type Mounted } from './issue-list-harness.js';
import { choose, mountWithMenu, rightClick, settle } from './menu-harness.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class NoResize {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver ??= NoResize;
window.scrollTo = () => undefined;
Element.prototype.scrollIntoView = () => undefined;

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.replaceChildren();
});

describe('removing a member from the team menu', () => {
  it('asks first, and removes the one chosen', async () => {
    const app = new IssueApp([]);
    app.role = 'admin';
    mounted = await mountWithMenu(
      app,
      '/team/ENG/issues',
      <>
        <button type="button" {...rowTargetProps('team', ENG)}>
          Team row
        </button>
        <RemoveMemberDialog />
      </>,
    );
    const team = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Team row');
    await rightClick(team as HTMLElement);
    await choose('Remove member…');
    const person = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) =>
      option.textContent?.includes('Ada'),
    );
    await settle(() => person?.click());
    expect(app.dispatched).toEqual([]);
    const confirm = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Remove',
    );
    await settle(() => confirm?.click());
    expect(app.dispatched).toEqual([
      { op: 'team.removeMember', input: { team: ENG, user: 'u-ada' } },
    ]);
  });
});
