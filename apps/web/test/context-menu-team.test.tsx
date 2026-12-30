/**
 * @vitest-environment jsdom
 */
// The sidebar team menu, and "Remove member…" from `Mod+K` for that team: the person chosen, by id, and only after a yes.
import { afterEach, describe, expect, it } from 'vitest';
import { rowTargetProps } from '../src/features/context-menu/row-commands.js';
import { RemoveMemberDialog } from '../src/features/teams/RemoveMemberDialog.js';
import { ENG } from './issue-list-fixtures.js';
import { IssueApp, type Mounted } from './issue-list-harness.js';
import { choose, menus, mountWithMenu, rightClick, settle } from './menu-harness.js';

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

const teamRow = () =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === 'Team row') as HTMLElement;

describe('the sidebar team menu', () => {
  it('holds exactly the table’s commands, Leave team last (§3.11)', async () => {
    const app = new IssueApp([]);
    app.role = 'admin';
    mounted = await mountWithMenu(
      app,
      '/team/ENG/issues',
      <button type="button" {...rowTargetProps('team', ENG)}>
        Team row
      </button>,
      [{ id: ENG, key: 'ENG', name: 'Engineering' }],
    );
    await settle(() => mounted?.commands().register('issue:create', { run: () => undefined }));
    await rightClick(teamRow());
    const labels = [...(menus()[0]?.querySelectorAll('[role="menuitem"] [class*="label"]') ?? [])];
    expect(labels.map((l) => l.textContent)).toEqual([
      'Create issue in ENG',
      'Team settings',
      'Add ENG to favorites',
      'Leave team…',
    ]);
  });
});

describe('removing a member from a team', () => {
  it('is chosen in Mod+K for the team, asks first, and removes the one chosen', async () => {
    const app = new IssueApp([]);
    app.role = 'admin';
    // `Mod+K` also records the command as recent; only the removal matters here.
    const removals = () => app.dispatched.filter((call) => call.op !== 'recent.record');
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
    await settle(() => teamRow().focus());
    await settle(() => mounted?.commands().invoke('ui:command-menu'));
    const command = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) =>
      option.textContent?.includes('Remove member'),
    );
    await settle(() => command?.click());
    const person = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) =>
      option.textContent?.includes('Ada'),
    );
    await settle(() => person?.click());
    expect(removals()).toEqual([]);
    const confirm = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Remove',
    );
    await settle(() => confirm?.click());
    expect(removals()).toEqual([{ op: 'team.removeMember', input: { team: ENG, user: 'u-ada' } }]);
  });
});

describe('leaving from a mounted team menu', () => {
  const open = async (app: IssueApp) => {
    mounted = await mountWithMenu(
      app,
      '/team/ENG/issues',
      <button type="button" {...rowTargetProps('team', ENG)}>
        Team row
      </button>,
    );
    await rightClick(teamRow());
  };
  const left = (app: IssueApp) => app.dispatched.filter((call) => call.op === 'team.leave');

  it('leaves the team the menu names', async () => {
    const app = new IssueApp([]);
    await open(app);
    await choose('Leave team…');
    await choose('Leave ENG');
    expect(left(app)).toEqual([{ op: 'team.leave', input: { team: ENG } }]);
  });

  it('tells the last member of a private team why they can’t, and sends nothing', async () => {
    const app = new IssueApp([]);
    app.privateTeams.add(ENG);
    await open(app);
    await choose('Leave team…');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      'A private team needs at least one member.',
    );
    expect(left(app)).toEqual([]);
  });
});
