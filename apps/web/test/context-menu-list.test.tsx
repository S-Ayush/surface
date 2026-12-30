/**
 * @vitest-environment jsdom
 */
// SPEC-022 §3.5 and §3.11 on the mounted team list: the menu is opened on a real row and an item
// chosen, as a user does it.
import { afterEach, describe, expect, it } from 'vitest';
import { useCurrentTarget } from '../src/command-menu/context.js';
import { focusMemory } from '../src/features/issues/focus-model.js';
import { DEFAULT_VIEW_STATE } from '@surface/domain';
import { ENG, ENG_TODO, ME } from './issue-list-fixtures.js';
import { IssueApp, issue, type Mounted } from './issue-list-harness.js';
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
  focusMemory.clear();
  localStorage.clear();
  document.body.replaceChildren();
});

const todo = issue({ title: 'Fix login', number: 42, statusId: ENG_TODO });
const other = issue({ title: 'Ship it', number: 43, statusId: ENG_TODO });

const row = (title: string) => {
  const found = [...document.querySelectorAll<HTMLElement>('[role="row"]')].find((element) =>
    element.textContent?.includes(title),
  );
  if (found === undefined) throw new Error(`No row ${title}`);
  return found;
};

describe('a submenu choice (two people with one name)', () => {
  it('assigns the one chosen, not the first with that name', async () => {
    const app = new IssueApp([todo, other]);
    app.extraUsers.push({
      id: 'u-bob-2',
      name: 'Bob',
      displayName: 'bob2',
      email: 'b2@example.com',
      active: true,
    });
    mounted = await mountWithMenu(app, '/team/ENG/issues');
    await rightClick(row('Fix login'));
    await choose('Assignee');
    expect(menuItems('Bob')).toHaveLength(2);
    await choose('Bob', 1);
    expect(app.dispatched).toEqual([
      { op: 'issue.update', input: { issue: todo.id, assignee: 'u-bob-2' } },
    ]);
  });
});

describe('a change to the list while the menu is open', () => {
  it('leaves the menu open and focus inside it', async () => {
    const app = new IssueApp([todo, other]);
    mounted = await mountWithMenu(app, '/team/ENG/issues');
    await rightClick(row('Fix login'));
    await choose('Labels');
    await choose('Perf');
    // The delta the toggle brings back, and someone else's new issue above the row.
    await settle(() => {
      app.setIssues([
        issue({ title: 'New one', number: 40, statusId: ENG_TODO, priority: 1 }),
        { ...todo, labelIds: ['x'] },
        other,
      ]);
    });
    expect(menus().length).toBeGreaterThan(0);
    expect(menuItems('Perf')).toHaveLength(1);
    expect(document.activeElement?.closest('[role="menu"]')).not.toBeNull();
  });
});

describe('a command that lists issues', () => {
  it('opens a searchable page of the command menu, not a submenu of every issue', async () => {
    const app = new IssueApp([todo, other]);
    mounted = await mountWithMenu(app, '/team/ENG/issues');
    await rightClick(row('Fix login'));
    await choose('Create related');
    await choose('Set parent…');
    expect(menus()).toHaveLength(0);
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.querySelector('input')).not.toBeNull();
    expect(dialog?.textContent).toContain('ENG-43 · Ship it');
  });
});

describe('the bulk bar’s More', () => {
  it('sits outside the actions that a narrow screen hides, and opens the selection’s menu', async () => {
    const app = new IssueApp([todo, other]);
    mounted = await mountWithMenu(app, '/team/ENG/issues');
    await settle(() => mounted?.commands().invoke('list:select-all'));
    const more = [...document.querySelectorAll('button')].find((b) => b.textContent === 'More…');
    expect(more?.parentElement?.className).toContain('trailing');
    await settle(() => more?.click());
    expect(menus()[0]?.textContent).toContain('2 issues');
  });
});

describe('a built-in tab', () => {
  it('saves the display on screen as the team’s default', async () => {
    const app = new IssueApp([todo, other]);
    mounted = await mountWithMenu(app, '/team/ENG/issues');
    const tab = [...document.querySelectorAll('nav a')].find((a) => a.textContent === 'All issues');
    if (tab === undefined) throw new Error('No tab');
    await rightClick(tab);
    await choose('Set display as default for everyone');
    expect(app.dispatched.map((call) => call.op)).toEqual(['view.setDefaultDisplay']);
  });
});

describe('a saved view’s tab', () => {
  it('has the view’s commands in the table’s order, and asks before deleting', async () => {
    const app = new IssueApp([todo, other]);
    app.setViews([
      {
        id: 'view-quiet',
        model: 'issue',
        name: 'Quiet',
        description: '',
        icon: null,
        color: null,
        scope: 'team',
        teamId: ENG,
        ownerId: ME,
        creatorId: ME,
        filters: { and: [{ field: 'priority', op: 'in', value: [1] }] },
        display: DEFAULT_VIEW_STATE,
      },
    ]);
    mounted = await mountWithMenu(app, '/team/ENG/issues');
    const tab = [...document.querySelectorAll('nav a')].find((a) => a.textContent === 'Quiet');
    if (tab === undefined) throw new Error('No tab');
    await rightClick(tab);
    const labels = [...(menus()[0]?.querySelectorAll('[role="menuitem"] [class*="label"]') ?? [])];
    expect(labels.map((l) => l.textContent)).toEqual([
      'Edit view…',
      'Duplicate view…',
      'Copy view URL',
      'Add to favorites',
      'Set display as default for everyone',
      'Delete view…',
    ]);
    await choose('Delete view…');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Quiet');
    expect(app.dispatched).toEqual([]);
  });
});

describe('text selected by the right-click itself (macOS)', () => {
  const select = (element: Element) => {
    const range = document.createRange();
    range.selectNodeContents(element.parentElement ?? element);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
  };
  const press = (element: Element) =>
    element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 2 }));
  const title = () => {
    const found = [...row('Fix login').querySelectorAll('*')].find(
      (element) => element.childElementCount === 0 && element.textContent === 'Fix login',
    );
    if (found === undefined) throw new Error('No title');
    return found;
  };

  it('opens our menu when the word was selected after the press', async () => {
    const app = new IssueApp([todo, other]);
    mounted = await mountWithMenu(app, '/team/ENG/issues');
    const text = title();
    press(text);
    select(text);
    await rightClick(text);
    expect(menus()).not.toHaveLength(0);
  });

  it('leaves the browser’s menu on text selected before the press', async () => {
    const app = new IssueApp([todo, other]);
    mounted = await mountWithMenu(app, '/team/ENG/issues');
    const text = title();
    select(text);
    press(text);
    await rightClick(text);
    expect(menus()).toHaveLength(0);
  });
});

describe('after a team tab is clicked', () => {
  it('no longer has the tab as the command target', async () => {
    const app = new IssueApp([todo, other]);
    let kind = '';
    function Probe() {
      kind = useCurrentTarget().kind;
      return null;
    }
    mounted = await mountWithMenu(app, '/team/ENG/issues', <Probe />);
    const tab = [...document.querySelectorAll<HTMLElement>('nav a')].find(
      (a) => a.textContent === 'All issues',
    );
    if (tab === undefined) throw new Error('No tab');
    await settle(() => tab.focus());
    expect(kind).toBe('teamTab');
    await settle(() => tab.click());
    expect(kind).not.toBe('teamTab');
  });
});
