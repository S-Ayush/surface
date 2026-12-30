/**
 * @vitest-environment jsdom
 */
// Moves through the mounted list and board, with a fake dispatcher (SPEC-020 §3.6, §3.7, AC-10;
// SPEC-022 §3.4, AC-36). The pure planning is in `move-commands.test.ts`.
import { DEFAULT_VIEW_STATE, type ViewState } from '@surface/domain';
import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { announcer } from '../src/features/issues/announcer.js';
import {
  ONE_AT_A_TIME,
  ORDER_BY_MANUAL,
  topBlockOf,
  withTopPosition,
} from '../src/features/views/move-commands.js';
import { ENG, ENG_DOING, ENG_TODO, ME, OTHER, uuid } from './issue-list-fixtures.js';
import { IssueApp, issue, mountLists, type Mounted } from './issue-list-harness.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class NoResize {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver ??= NoResize;
window.scrollTo = () => undefined;
HTMLElement.prototype.scrollTo = () => undefined;
Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 2000 });
Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 4000 });

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  localStorage.clear();
  sessionStorage.clear();
});

const manual = { ordering: { field: 'manual', reversed: false } } as const;

const row = (number: number, extra: object = {}) => ({
  ...issue({ number, statusId: ENG_TODO }),
  sortOrder: `a${String(number)}`,
  parentId: null,
  ...extra,
});

async function open(issues: ReturnType<typeof row>[], display: Partial<ViewState> = {}) {
  const app = new IssueApp(issues);
  app.displayChoices.push({
    target: 'team',
    teamId: ENG,
    tab: 'all',
    display: { ...DEFAULT_VIEW_STATE, ...manual, ...display },
  });
  mounted = await mountLists(app, '/team/ENG/issues');
  return app;
}

const all = <E extends Element>(selector: string) => [...document.querySelectorAll<E>(selector)];

async function settle(run: () => void) {
  await act(async () => {
    run();
    await Promise.resolve();
  });
}

const command = (id: Parameters<ReturnType<Mounted['commands']>['run']>[0]) =>
  settle(() => mounted?.commands().run(id));
const reason = (id: Parameters<ReturnType<Mounted['commands']>['reason']>[0]) =>
  mounted?.commands().reason(id);

/** The rows or cards of an issue, in document order: under Label grouping it has several. */
const copies = (identifier: string) =>
  all<HTMLElement>('[role="option"], [role="treegrid"] [role="row"]').filter((element) =>
    new RegExp(`${identifier}(?!\\d)`).test(element.textContent ?? ''),
  );
const focus = (identifier: string, copy = 0) => settle(() => copies(identifier)[copy]?.focus());
const select = (identifier: string) =>
  settle(() => document.querySelector<HTMLElement>(`[aria-label="Select ${identifier}"]`)?.click());

interface Patch {
  issue: string;
  status?: string;
  assignee?: unknown;
  addLabels?: string[];
  removeLabels?: string[];
  position?: unknown;
}
const patches = (app: IssueApp): Patch[] =>
  app.dispatched.flatMap(({ op, input }) =>
    op === 'issue.bulkUpdate'
      ? (input as { updates: Patch[] }).updates
      : op === 'issue.update'
        ? [input as Patch]
        : [],
  );

describe('keyboard moves in the list (AC-10)', () => {
  it('sends the position between the new neighbours, and nothing at an edge', async () => {
    const [one, two, three] = [row(1), row(2), row(3)];
    const app = await open([one, two, three]);
    await focus('ENG-1');
    await command('issue:move-up');
    expect(app.dispatched).toEqual([]);
    await command('issue:move-down');
    expect(patches(app)).toEqual([
      { issue: one.id, position: { after: two.id, before: three.id } },
    ]);
  });

  it('is unavailable, with the reason, when the order is not manual', async () => {
    const app = await open([row(1), row(2)], {
      ordering: { field: 'title', reversed: false },
    });
    await focus('ENG-1');
    expect(reason('issue:move-down')).toBe(ORDER_BY_MANUAL);
    await command('issue:move-down');
    expect(app.dispatched).toEqual([]);
  });

  it('is unavailable with several selected', async () => {
    const app = await open([row(1), row(2), row(3)]);
    await select('ENG-1');
    await select('ENG-2');
    await focus('ENG-1');
    expect(reason('issue:move-down')).toBe(ONE_AT_A_TIME);
    await command('issue:move-top');
    expect(app.dispatched).toEqual([]);
  });
});

// Empty columns are hidden, so a third issue holds the column the move goes to.
const beside = () => row(9, { statusId: ENG_DOING });

describe('moving a selection on a board (AC-36)', () => {
  it('changes the column only: each issue keeps its own swimlane', async () => {
    const mine = row(1, { assigneeId: ME });
    const theirs = row(2, { assigneeId: OTHER });
    const app = await open([mine, theirs, beside()], { layout: 'board', subGrouping: 'assignee' });
    await select('ENG-1');
    await select('ENG-2');
    await focus('ENG-1');
    await command('board:move-right');
    expect(patches(app).map((patch) => [patch.issue, patch.status, 'assignee' in patch])).toEqual([
      [mine.id, ENG_DOING, false],
      [theirs.id, ENG_DOING, false],
    ]);
  });

  it('moves the focused copy of an issue with two labels, not its first', async () => {
    const both = row(1, { labelIds: [uuid(1), uuid(2)] });
    const web = row(2, { labelIds: [uuid(2)] });
    const app = await open([both, web, row(3)], { layout: 'board', grouping: 'label' });
    await select('ENG-1');
    await select('ENG-2');
    // Columns are Perf, Web, No label: the second copy of ENG-1 is the one under Web.
    await focus('ENG-1', 1);
    // Left of Web is Perf. Taken from the Perf copy, the issue would already be there.
    await command('board:move-left');
    const patch = patches(app).find((sent) => sent.issue === both.id);
    expect(patch?.removeLabels).toEqual([uuid(2)]);
  });

  it('moves the selected issues of a collapsed lane too, and says how many', async () => {
    const mine = row(1, { assigneeId: ME });
    const theirs = row(2, { assigneeId: OTHER });
    const app = await open([mine, theirs, beside()], { layout: 'board', subGrouping: 'assignee' });
    await select('ENG-1');
    await select('ENG-2');
    const lane = all<HTMLElement>('button[aria-expanded="true"]').find((button) =>
      (button.closest('div')?.textContent ?? '').includes('bob'),
    );
    await settle(() => lane?.click());
    expect(copies('ENG-2')).toEqual([]);
    await focus('ENG-1');
    await command('board:move-right');
    expect(patches(app).map((patch) => patch.issue)).toEqual([mine.id, theirs.id]);
    expect(announcer.snapshot().text).toContain('2 issues');
  });
});

describe('the automatic top move on a manually ordered board (AC-10, D16)', () => {
  const doing = () => row(3, { statusId: ENG_DOING });

  it('puts one issue first in its new column, and adds nothing for its current value', async () => {
    const [one, two] = [row(1), doing()];
    await open([one, two], { layout: 'board' });
    expect(withTopPosition({ issue: one.id, status: ENG_DOING }).position).toEqual({
      before: two.id,
    });
    expect(withTopPosition({ issue: two.id, status: ENG_DOING }).position).toBeUndefined();
    expect(withTopPosition({ issue: one.id, addLabels: [uuid(1)] }).position).toBeUndefined();
  });

  it('puts a selection at the top as one block, in view order', async () => {
    const [first, second, there] = [row(1), row(2), doing()];
    await open([first, second, there], { layout: 'board' });
    await select('ENG-2');
    await select('ENG-1');
    const block = topBlockOf([
      { issue: second.id, status: ENG_DOING },
      { issue: first.id, status: ENG_DOING },
    ]);
    expect(block?.flat()).toEqual([
      { issue: first.id, status: ENG_DOING, position: { before: there.id } },
      { issue: second.id, status: ENG_DOING, position: { after: first.id, before: there.id } },
    ]);
  });
});
