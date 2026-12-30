/**
 * @vitest-environment jsdom
 */
// The move commands in the right-click menu of a card and of a selection (SPEC-022 §3.5, PLAN-020).
import { DEFAULT_VIEW_STATE } from '@surface/domain';
import { afterEach, describe, expect, it } from 'vitest';
import { focusMemory } from '../src/features/issues/focus-model.js';
import { ENG, ENG_DOING, ENG_TODO } from './issue-list-fixtures.js';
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
HTMLElement.prototype.scrollTo = () => undefined;
Element.prototype.scrollIntoView = () => undefined;
Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 2000 });
Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 4000 });

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  focusMemory.clear();
  localStorage.clear();
  sessionStorage.clear();
  document.body.replaceChildren();
});

const row = (number: number, statusId: string) => ({
  ...issue({ number, statusId }),
  sortOrder: `a${String(number)}`,
});
const one = row(1, ENG_TODO);
const two = row(2, ENG_TODO);
const three = row(3, ENG_DOING);

async function openBoard() {
  const app = new IssueApp([one, two, three]);
  app.displayChoices.push({
    target: 'team',
    teamId: ENG,
    tab: 'all',
    display: {
      ...DEFAULT_VIEW_STATE,
      layout: 'board',
      ordering: { field: 'manual', reversed: false },
    },
  });
  mounted = await mountWithMenu(app, '/team/ENG/issues');
  return app;
}

const card = (identifier: string) => {
  const found = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((element) =>
    new RegExp(`${identifier}(?!\\d)`).test(element.textContent ?? ''),
  );
  if (found === undefined) throw new Error(`No card ${identifier}`);
  return found;
};

const MOVES = [
  'Move up',
  'Move down',
  'Move to top',
  'Move to bottom',
  'Move to previous column',
  'Move to next column',
];
/** The labels of the open submenu that are move commands. */
const offered = () => MOVES.filter((label) => menuItems(label).length > 0);

const movedIssues = (app: IssueApp) =>
  app.dispatched
    .flatMap(({ input }) => {
      const sent = input as { issue?: string; updates?: { issue: string }[] };
      return sent.updates?.map((patch) => patch.issue) ?? (sent.issue ? [sent.issue] : []);
    })
    .sort();

describe('Move in the menu of a board', () => {
  it('lists the six moves on a card, and moves that card', async () => {
    const app = await openBoard();
    await rightClick(card('ENG-2'));
    await choose('Move');
    expect(offered()).toEqual(MOVES);
    await choose('Move to top');
    expect(menus()).toHaveLength(0);
    expect(app.dispatched).toEqual([
      { op: 'issue.update', input: { issue: two.id, position: { before: one.id } } },
    ]);
  });

  it('lists the column moves on a selection: the block moves', async () => {
    const app = await openBoard();
    await settle(() => mounted?.commands().invoke('list:select-all'));
    await rightClick(card('ENG-1'));
    expect(menus()[0]?.textContent).toContain('3 issues');
    await choose('Move');
    expect(offered()).toEqual(['Move to previous column', 'Move to next column']);
    await choose('Move to next column');
    expect(movedIssues(app)).toEqual([one.id, two.id, three.id].sort());
  });

  it('moves only an unselected card while others are selected, and keeps them (D8)', async () => {
    const app = await openBoard();
    for (const identifier of ['ENG-1', 'ENG-3']) {
      await settle(() =>
        document.querySelector<HTMLElement>(`[aria-label="Select ${identifier}"]`)?.click(),
      );
    }
    await rightClick(card('ENG-2'));
    await choose('Move');
    expect(offered()).toEqual(MOVES);
    await choose('Move to next column');
    expect(movedIssues(app)).toEqual([two.id]);
  });
});
