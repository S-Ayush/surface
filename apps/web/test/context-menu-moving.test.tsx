/**
 * @vitest-environment jsdom
 */
// SPEC-022 §3.11: the list moves under an open menu (a sync delta, someone else's change). A
// top-level command still acts on the item the menu names, and on no other.
import { DEFAULT_VIEW_STATE } from '@surface/domain';
import { afterEach, describe, expect, it } from 'vitest';
import { deleteRequests } from '../src/features/issues/delete-flow.js';
import { focusMemory } from '../src/features/issues/focus-model.js';
import { DES, DES_TODO, ENG, ENG_DONE, ENG_TODO, ME } from './issue-list-fixtures.js';
import { IssueApp, issue, type Mounted } from './issue-list-harness.js';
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
Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 600 });

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  deleteRequests.close();
  focusMemory.clear();
  localStorage.clear();
  document.body.replaceChildren();
});

const todo = issue({ title: 'Fix login', number: 42, statusId: ENG_TODO });
const other = issue({ title: 'Ship it', number: 43, statusId: ENG_TODO });
const above = issue({ title: 'New one', number: 40, statusId: ENG_TODO, priority: 1 });

const item = (role: string, title: string) => {
  const found = [...document.querySelectorAll<HTMLElement>(role)].find((element) =>
    element.textContent?.includes(title),
  );
  if (found === undefined) throw new Error(`No item ${title}`);
  return found;
};
const row = (title: string) => item('[role="row"]', title);

const assigned = (app: IssueApp) => app.dispatched;
const toMe = [{ op: 'issue.update', input: { issue: todo.id, assignee: ME } }];

async function open(app: IssueApp, path = '/team/ENG/issues') {
  mounted = await mountWithMenu(app, path);
  await settle();
}

describe('an issue inserted above the menu’s row', () => {
  it.each(['Assign to me', 'Delete…', 'Rename…'])('%s still acts on that issue', async (label) => {
    const app = new IssueApp([todo, other]);
    await open(app);
    await rightClick(row('Fix login'));
    await settle(() => app.setIssues([above, todo, other]));
    await choose(label);
    if (label === 'Assign to me') expect(assigned(app)).toEqual(toMe);
    else if (label === 'Delete…') {
      expect(deleteRequests.snapshot()?.identifier).toBe('ENG-42');
    } else {
      // The title is edited on the issue's own page (SPEC-012 §3.6).
      expect(document.body.textContent).toContain('/issue/ENG-42/');
    }
  });
});

describe('the menu’s row leaving the list', () => {
  const leave = async (label: string) => {
    const app = new IssueApp([todo, other]);
    await open(app);
    await rightClick(row('Fix login'));
    await settle(() => app.setIssues([{ ...todo, teamId: DES, statusId: DES_TODO }, other]));
    expect(menus().length).toBeGreaterThan(0);
    await choose(label);
    return app;
  };

  it('still assigns that issue', async () => {
    expect(assigned(await leave('Assign to me'))).toEqual(toMe);
  });

  it('still asks about deleting that issue', async () => {
    await leave('Delete…');
    // The same issue, under the team it moved to.
    expect(deleteRequests.snapshot()?.issueId).toBe(todo.id);
  });

  it('says why it can’t rename in place', async () => {
    const app = await leave('Rename…');
    expect(document.body.textContent).toContain('no longer in this list');
    expect(app.dispatched).toEqual([]);
  });
});

describe('a board card that moves column under its menu', () => {
  it('still assigns that issue', async () => {
    const app = new IssueApp([todo, other]);
    app.displayChoices.push({
      target: 'team',
      teamId: ENG,
      tab: 'all',
      userId: ME,
      display: { ...DEFAULT_VIEW_STATE, layout: 'board' },
    });
    await open(app, '/team/ENG/all');
    await rightClick(item('[data-context-target="issue"]', 'Fix login'));
    await settle(() => app.setIssues([{ ...todo, statusId: ENG_DONE }, other]));
    await choose('Assign to me');
    expect(assigned(app)).toEqual(toMe);
  });
});

describe('a selection that shrinks under its menu', () => {
  it('acts on what is left of it, and on nothing else', async () => {
    const third = issue({ title: 'Third', number: 44, statusId: ENG_TODO });
    const app = new IssueApp([todo, other, third]);
    await open(app);
    await settle(() => mounted?.commands().invoke('list:select-all'));
    await rightClick(row('Fix login'));
    await settle(() => app.setIssues([todo, third]));
    await choose('Assign to me');
    const input = assigned(app)[0]?.input as { updates?: { issue: string }[] } | undefined;
    expect(input?.updates?.map((u) => u.issue).sort()).toEqual([todo.id, third.id]);
  });
});
