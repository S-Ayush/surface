/**
 * @vitest-environment jsdom
 */
// The board and list through their mounted pages: pointer drags, `+` presets, the top move from the
// pickers, undo, and focus (SPEC-020 §3.5 to §3.7; SPEC-022 §3.4, §3.6, §3.8).
import { DEFAULT_VIEW_STATE, type ViewState } from '@surface/domain';
import { Label, Project, Team, WorkflowStatus } from '@surface/domain/model';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  takeComposerRequest,
  type ComposerRequest,
} from '../src/features/issues/composer-request.js';
import type * as ViewGroups from '../src/features/issues/view-groups.js';
import { announcer } from '../src/features/issues/announcer.js';
import { bulkSingleChoice } from '../src/features/issues/bulk-pickers.js';
import { sendBulk } from '../src/features/issues/bulk-send.js';
import { sendIssueUpdate } from '../src/features/issues/pickers/send.js';
import { UndoHost } from '../src/features/undo/UndoHost.js';
import { GROUP_THE_BOARD } from '../src/features/views/move-commands.js';
import { useCommand } from '../src/shortcuts/ShortcutProvider.js';
import {
  DES,
  DES_DONE,
  DES_TODO,
  ENG,
  ENG_DOING,
  ENG_DONE,
  ENG_TODO,
  ME,
  OTHER,
  uuid,
} from './issue-list-fixtures.js';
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

/** `ListGroup.dropKey` is optional; the builders set it, so a test takes it away. */
const noDropKeys = vi.hoisted(() => ({ on: false }));
vi.mock('../src/features/issues/view-groups.js', async (original) => {
  const real = await original<typeof ViewGroups>();
  return {
    ...real,
    buildViewGroups: (...args: Parameters<typeof real.buildViewGroups>) => {
      const groups = real.buildViewGroups(...args);
      return noDropKeys.on ? groups.map(({ dropKey: _dropKey, ...group }) => group) : groups;
    },
  };
});

let mounted: Mounted | undefined;
/** What `document.elementFromPoint` answers: jsdom lays nothing out. */
let under: Element | null = null;
document.elementFromPoint = () => under;

afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  under = null;
  vi.restoreAllMocks();
  noDropKeys.on = false;
  localStorage.clear();
  sessionStorage.clear();
});

const APOLLO = uuid(900);
const manual = { ordering: { field: 'manual', reversed: false } } as const;

const row = (number: number, extra: object = {}) => ({
  ...issue({ number, statusId: ENG_TODO }),
  sortOrder: `a${String(number)}`,
  parentId: null as string | null,
  projectId: null as string | null,
  cycleId: null as string | null,
  ...extra,
});
type Row = ReturnType<typeof row>;

interface Patch {
  issue: string;
  status?: string;
  assignee?: unknown;
  project?: string | null;
  addLabels?: string[];
  removeLabels?: string[];
  position?: unknown;
}
const patchesOf = (op: string, input: unknown): Patch[] =>
  op === 'issue.bulkUpdate'
    ? (input as { updates: Patch[] }).updates
    : op === 'issue.update'
      ? [input as Patch]
      : [];
const patches = (app: IssueApp) => app.dispatched.flatMap((d) => patchesOf(d.op, d.input));

interface Recorder {
  begin(op: unknown, input: unknown, read: unknown): { settle(outcome: unknown): void } | undefined;
}

/**
 * Gives the harness's store what a real one does for these tests: a project, an optimistic apply,
 * and an undo record for a single change.
 */
function live(app: IssueApp) {
  const store = app.store as unknown as {
    pool: { all(model: unknown): readonly unknown[]; get(model: unknown, id: string): unknown };
    dispatch(op: { name: string }, input: unknown, options?: DispatchOptions): Promise<unknown>;
    readView?: () => unknown;
    setActionRecorder?: (recorder: Recorder | undefined) => void;
  };
  interface DispatchOptions {
    unrecorded?: boolean;
    onResult?: (result: { status: string; skipped: string[] }) => void;
  }
  const all = store.pool.all.bind(store.pool);
  store.pool.all = (model) =>
    model === Project
      ? [{ id: APOLLO, name: 'Apollo', deletedAt: null, status: 'planned', teamIds: [ENG] }]
      : model === Label
        ? [...all(model), { ...(all(model)[0] as object), id: uuid(3), name: 'Zed' }]
        : all(model);
  const MODELS: Record<string, unknown> = { Team, WorkflowStatus, Project };
  const rows = (model: string): readonly unknown[] =>
    model === 'Issue' ? app.issues.get() : store.pool.all(MODELS[model]);
  const read = () => ({
    get: (model: string, id: string) =>
      rows(model).find((found) => (found as { id: string }).id === id),
    find: (model: string, fields: Record<string, unknown>) =>
      rows(model).filter((found) =>
        Object.entries(fields).every(
          ([key, value]) => (found as Record<string, unknown>)[key] === value,
        ),
      ),
    neighbour: () => undefined,
  });
  let recorder: Recorder | undefined;
  store.readView = read;
  store.setActionRecorder = (next) => {
    recorder = next;
  };
  const dispatch = store.dispatch.bind(store);
  store.dispatch = (op, input, options) => {
    const record = options?.unrecorded === true ? undefined : recorder?.begin(op, input, read());
    void dispatch(op, input);
    for (const patch of patchesOf(op.name, input)) {
      app.setIssues(
        app.issues.get().map((i) => {
          if (i.id !== patch.issue) return i;
          const next = { ...i } as Row;
          if (patch.status !== undefined) next.statusId = patch.status;
          if (patch.project !== undefined) next.projectId = patch.project;
          next.labelIds = [
            ...next.labelIds.filter((id) => !(patch.removeLabels ?? []).includes(id)),
            ...(patch.addLabels ?? []),
          ];
          return next;
        }),
      );
    }
    record?.settle({ status: 'confirmed' });
    options?.onResult?.({ status: 'confirmed', skipped: [] });
    return Promise.resolve({ status: 'confirmed' });
  };
}

async function open(
  issues: Row[],
  display: Partial<ViewState> = {},
  options: { path?: string; hosts?: React.ReactNode; live?: boolean } = {},
) {
  const app = new IssueApp(issues);
  const path = options.path ?? '/team/ENG/issues';
  app.displayChoices.push({
    ...(path === '/my-issues'
      ? { target: 'myIssues', tab: 'assigned' }
      : { target: 'team', teamId: ENG, tab: 'all' }),
    display: { ...DEFAULT_VIEW_STATE, ...display },
  });
  if (options.live === true) live(app);
  mounted = await mountLists(app, path, options.hosts);
  return app;
}

async function settle(run: () => void) {
  await act(async () => {
    run();
    await Promise.resolve();
  });
}
type CommandName = Parameters<ReturnType<Mounted['commands']>['run']>[0];
const command = (id: CommandName) => settle(() => mounted?.commands().run(id));

const all = <E extends Element>(selector: string) => [...document.querySelectorAll<E>(selector)];
const copies = (identifier: string) =>
  all<HTMLElement>('[role="option"], [role="treegrid"] [role="row"]').filter((element) =>
    new RegExp(`${identifier}(?!\\d)`).test(element.textContent ?? ''),
  );
const copy = (identifier: string, at = 0) => {
  const found = copies(identifier)[at];
  if (found === undefined) throw new Error(`No ${identifier} copy ${String(at)}`);
  return found;
};
const focus = (identifier: string, at = 0) => settle(() => copy(identifier, at).focus());
const select = (identifier: string) =>
  settle(() => document.querySelector<HTMLElement>(`[aria-label="Select ${identifier}"]`)?.click());

function pointer(type: string, target: Element | Document, x: number, y: number, buttons = 1) {
  const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, buttons });
  Object.defineProperties(event, {
    pointerId: { value: 1 },
    pointerType: { value: 'mouse' },
  });
  return settle(() => {
    target.dispatchEvent(event);
  });
}
/** Grabs `from`, moves over `over` at (x, y) and lets go. */
async function drag(from: Element, over: Element | null, x: number, y: number) {
  await pointer('pointerdown', from, 5, 5);
  under = over;
  await pointer('pointermove', document, x, y);
  await pointer('pointerup', document, x, y, 0);
}
const layOut = () =>
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    right: 4000,
    bottom: 4000,
    width: 4000,
    height: 4000,
  } as DOMRect);

describe('a drag on a mounted page', () => {
  it('moves a list row to the group it is dropped on', async () => {
    const [one, two] = [row(1), row(2, { statusId: ENG_DOING })];
    const app = await open([one, two]);
    await drag(copy('ENG-1'), copy('ENG-2'), 200, 200);
    expect(patches(app)).toEqual([{ issue: one.id, status: ENG_DOING }]);
  });

  it('moves a board card to the column it is dropped on', async () => {
    const [one, two] = [row(1), row(2, { statusId: ENG_DOING })];
    const app = await open([one, two], { layout: 'board' });
    layOut();
    await drag(copy('ENG-1'), null, 340, 100);
    expect(patches(app)).toEqual([{ issue: one.id, status: ENG_DOING }]);
  });

  it('changes only the column when dropped on a hidden one: the swimlane stays', async () => {
    const [one, two] = [
      row(1, { assigneeId: OTHER }),
      row(2, { statusId: ENG_DOING, assigneeId: ME }),
    ];
    const app = await open([one, two], {
      layout: 'board',
      subGrouping: 'assignee',
      hiddenColumns: { status: [`id:${ENG_DOING}`] },
    });
    const hidden = document.querySelector('[data-hidden-column]');
    expect(hidden).not.toBeNull();
    await drag(copy('ENG-1'), hidden, 340, 100);
    expect(patches(app)).toEqual([{ issue: one.id, status: ENG_DOING }]);
  });

  it('takes the selected issues of a collapsed list group along', async () => {
    const [one, two, three] = [
      row(1),
      row(2, { statusId: ENG_DOING }),
      row(3, { statusId: ENG_DONE }),
    ];
    const app = await open([one, two, three]);
    await select('ENG-1');
    await select('ENG-2');
    const inProgress = all<HTMLElement>('[role="row"][aria-expanded="true"]').find((element) =>
      element.textContent?.includes('In Progress'),
    );
    await settle(() => inProgress?.click());
    expect(copies('ENG-2')).toEqual([]);
    // ENG-3's group starts collapsed: drop on its header.
    const done = all<HTMLElement>('[role="row"][aria-expanded="false"]').find((element) =>
      element.textContent?.includes('Done'),
    );
    await drag(copy('ENG-1'), done ?? null, 200, 200);
    expect(patches(app).map((patch) => patch.issue)).toEqual([one.id, two.id]);
  });

  it('moves a row of My issues in its default display', async () => {
    const [one, two] = [
      row(1, { assigneeId: ME }),
      row(2, { statusId: ENG_DOING, assigneeId: ME }),
    ];
    const app = await open([one, two], {}, { path: '/my-issues' });
    await drag(copy('ENG-1'), copy('ENG-2'), 200, 200);
    expect(patches(app)).toEqual([{ issue: one.id, status: ENG_DOING }]);
  });

  it('is cancelled by Esc while peek is open, which stays open', async () => {
    const app = await open([row(1), row(2, { statusId: ENG_DOING })]);
    await focus('ENG-1');
    await command('list:peek');
    await pointer('pointerdown', copy('ENG-1'), 5, 5);
    under = copy('ENG-2');
    await pointer('pointermove', document, 200, 200);
    await command('ui:escape');
    await pointer('pointerup', document, 200, 200, 0);
    expect(app.dispatched).toEqual([]);
    expect(document.querySelector('aside[aria-label^="Peek"]')).not.toBeNull();
  });
});

/** Whether the drag preview is on screen: it is drawn straight into the body. */
const previewShown = () =>
  [...document.body.children].some((element) => element.getAttribute('aria-hidden') === 'true');
const spaceOn = async (identifier: string) => {
  await pointer('pointermove', copy(identifier), 10, 10, 0);
  under = copy(identifier);
  await command('list:peek');
};

describe('where a drag lands', () => {
  const column = () =>
    [row(1), row(2, { statusId: ENG_DOING }), row(3, { statusId: ENG_DOING })] as const;

  it('takes every selected card of a board along', async () => {
    const [one, two, three] = [row(1), row(2), row(3, { statusId: ENG_DOING })];
    const app = await open([one, two, three], { layout: 'board' });
    layOut();
    await select('ENG-1');
    await select('ENG-2');
    await drag(copy('ENG-1'), null, 340, 100);
    expect(
      patches(app)
        .map((patch) => patch.issue)
        .sort(),
    ).toEqual([one.id, two.id]);
  });

  it('takes selected cards of two swimlanes to a hidden column, changing only that', async () => {
    const [one, two, there] = [
      row(1, { assigneeId: OTHER }),
      row(2, { assigneeId: ME }),
      row(3, { statusId: ENG_DOING, assigneeId: ME }),
    ];
    const app = await open([one, two, there], {
      layout: 'board',
      subGrouping: 'assignee',
      hiddenColumns: { status: [`id:${ENG_DOING}`] },
    });
    await select('ENG-1');
    await select('ENG-2');
    await drag(copy('ENG-1'), document.querySelector('[data-hidden-column]'), 340, 100);
    const sent = patches(app);
    expect(sent.map((patch) => patch.status)).toEqual([ENG_DOING, ENG_DOING]);
    expect(sent.filter((patch) => patch.assignee !== undefined)).toEqual([]);
  });

  it.each([
    ['between two cards', 150, 'between'],
    ['below the last card', 3000, 'below'],
  ] as const)('puts a board card %s where it is dropped', async (_name, y, where) => {
    const [one, two, three] = column();
    const app = await open([one, two, three], { layout: 'board', ...manual });
    layOut();
    await drag(copy('ENG-1'), null, 340, y);
    expect(patches(app)[0]?.position).toEqual(
      where === 'between' ? { after: two.id, before: three.id } : { after: three.id },
    );
  });

  it.each([
    ['above', 200, 'above'],
    ['below', 3000, 'below'],
  ] as const)('puts a list row %s the row it is dropped on', async (_name, y, side) => {
    const [one, two, three] = column();
    const app = await open([one, two, three], manual);
    layOut();
    await drag(copy('ENG-1'), copy('ENG-3'), 200, y);
    expect(patches(app)[0]?.position).toEqual(
      side === 'above' ? { after: two.id, before: three.id } : { after: three.id },
    );
  });

  it('starts no drag from a row of a group that takes no drop', async () => {
    noDropKeys.on = true;
    await open([row(1), row(2)], manual);
    await pointer('pointerdown', copy('ENG-1'), 5, 5);
    under = copy('ENG-2');
    await pointer('pointermove', document, 200, 200);
    expect(previewShown()).toBe(false);
    await pointer('pointerup', document, 200, 200, 0);
  });

  it('shows what is being dragged where a drop is possible', async () => {
    await open([row(1), row(2)]);
    await pointer('pointerdown', copy('ENG-1'), 5, 5);
    await pointer('pointermove', document, 200, 200);
    expect(previewShown()).toBe(true);
    await pointer('pointerup', document, 200, 200, 0);
  });
});

describe('the board’s focus', () => {
  it('stays on the copy that moved under Label grouping', async () => {
    const one = row(1, { labelIds: [uuid(1), uuid(3)] });
    await open(
      [one, row(2, { labelIds: [uuid(2)] })],
      { layout: 'board', grouping: 'label' },
      { live: true },
    );
    layOut();
    await focus('ENG-1', 1);
    // Columns are Perf, Web, Zed: from under Zed onto Web.
    await drag(copy('ENG-1', 2 - 1), null, 340, 100);
    expect(copies('ENG-1').indexOf(document.activeElement as HTMLElement)).toBe(1);
  });

  it('goes to the card under the pointer on Space, and peeks that one', async () => {
    await open([row(1), row(2)], { layout: 'board' });
    await focus('ENG-1');
    await spaceOn('ENG-2');
    expect(document.querySelector('aside')?.getAttribute('aria-label')).toContain('ENG-2');
    expect(document.activeElement).toBe(copy('ENG-2'));
  });
});

describe('a picker or bulk change on a manually ordered board', () => {
  const two = () => [row(1), row(2), row(3, { statusId: ENG_DOING })] as const;

  it('puts a single change at the top of its new column', async () => {
    const [one, , there] = two();
    const app = await open([one, there], { layout: 'board', ...manual });
    await settle(() => void sendIssueUpdate(app.store, { issue: one.id, status: ENG_DOING }));
    expect(patches(app)).toEqual([
      { issue: one.id, status: ENG_DOING, position: { before: there.id } },
    ]);
  });

  it('puts a selection there as one block', async () => {
    const [one, second, there] = two();
    const app = await open([one, second, there], { layout: 'board', ...manual });
    await select('ENG-1');
    await select('ENG-2');
    await settle(() => {
      sendBulk(app.store, [
        { issue: one.id, status: ENG_DOING },
        { issue: second.id, status: ENG_DOING },
      ]);
    });
    expect(patches(app).map((patch) => patch.position)).toEqual([
      { before: there.id },
      { after: one.id, before: there.id },
    ]);
  });

  it('moves nothing when every selected issue is already in the column', async () => {
    const [one, two] = [row(1, { statusId: ENG_DOING }), row(2, { statusId: ENG_DOING })];
    const app = await open([one, two, row(3)], { layout: 'board', ...manual });
    await select('ENG-1');
    await select('ENG-2');
    await settle(() => {
      sendBulk(app.store, [
        { issue: one.id, status: ENG_DOING },
        { issue: two.id, status: ENG_DOING },
      ]);
    });
    expect(patches(app).map((patch) => patch.position)).toEqual([undefined, undefined]);
  });

  it.each([
    ['status', 'status' as const],
    ['status type', 'statusType' as const],
  ])(
    'puts a selection from two teams, sent by status name, at the top (%s)',
    async (_name, grouping) => {
      // My issues holds open issues only, so the shared name here is "Todo".
      const there = row(3, { assigneeId: ME });
      const engineering = row(1, { assigneeId: ME, statusId: ENG_DOING });
      const design = row(2, { assigneeId: ME, teamId: DES, statusId: DES_TODO });
      const app = await open(
        [engineering, design, there],
        { layout: 'board', ...manual, grouping },
        { path: '/my-issues' },
      );
      await select('ENG-1');
      await select('DES-2');
      const facts = [
        { id: engineering.id, statusId: ENG_DOING },
        { id: design.id, statusId: DES_TODO },
      ] as unknown as Parameters<typeof bulkSingleChoice>[1];
      await settle(() => {
        sendBulk(app.store, bulkSingleChoice('status', facts, 'Todo', { byName: true }));
      });
      const sent = patches(app);
      expect(sent.map((patch) => patch.status)).toEqual(['Todo', 'Todo']);
      // A block above the issue that was already there.
      expect(JSON.stringify(sent.map((patch) => patch.position))).toContain(
        `"before":"${there.id}"`,
      );
      expect(sent.every((patch) => patch.position !== undefined)).toBe(true);
    },
  );

  it('finds the column of another team’s status of the same name (My issues)', async () => {
    // The combined "Todo" column is headed by Engineering's status; Design's has another id.
    const engineering = row(1, { assigneeId: ME });
    const design = row(2, { assigneeId: ME, teamId: DES, statusId: DES_DONE });
    const app = await open(
      [engineering, design],
      { layout: 'board', ...manual },
      { path: '/my-issues' },
    );
    await settle(() => void sendIssueUpdate(app.store, { issue: design.id, status: DES_TODO }));
    expect(patches(app)[0]?.position).toEqual({ before: engineering.id });
  });
});

describe('the board’s `+`', () => {
  let asked: ComposerRequest | undefined;
  function Composer() {
    useCommand('issue:create', () => {
      asked = takeComposerRequest();
    });
    return null;
  }
  const add = async (label: string) => {
    asked = undefined;
    const button = document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
    if (button === null) throw new Error(`No button ${label}`);
    await settle(() => button.click());
    const request = asked as ComposerRequest | undefined;
    return request?.kind === 'group' ? request.add : undefined;
  };
  const board = (issues: Row[], display: Partial<ViewState>) =>
    open(issues, { layout: 'board', ...display }, { hosts: <Composer />, live: true });

  it('gives an empty cell its lane’s value', async () => {
    await board([row(1, { assigneeId: ME }), row(2, { statusId: ENG_DOING, assigneeId: OTHER })], {
      subGrouping: 'assignee',
    });
    expect(await add('Create issue in In Progress, ada')).toMatchObject({
      statusId: ENG_DOING,
      preset: { assigneeId: ME },
    });
  });

  it('gives a status type column its first status', async () => {
    await board([row(1)], { grouping: 'statusType' });
    expect(await add('Create issue in Unstarted')).toMatchObject({ statusId: ENG_TODO });
  });

  it('gives a project column its project', async () => {
    await board([row(1, { projectId: APOLLO })], { grouping: 'project' });
    expect(await add('Create issue in Apollo')).toMatchObject({ preset: { projectId: APOLLO } });
  });
});

describe('undo through the page (Mod+Z)', () => {
  const undo = () =>
    settle(() => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'z',
          code: 'KeyZ',
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });

  it('takes a keyboard move back', async () => {
    const [one, two] = [row(1), row(2, { statusId: ENG_DOING })];
    const app = await open([one, two], { layout: 'board' }, { hosts: <UndoHost />, live: true });
    await focus('ENG-1');
    await command('board:move-right');
    await undo();
    expect(patches(app).map((patch) => patch.status)).toEqual([ENG_DOING, ENG_TODO]);
  });

  it('takes a selection’s move to a project back', async () => {
    const [one, two, three] = [row(1), row(2), row(3, { projectId: APOLLO })];
    const app = await open(
      [one, two, three],
      { layout: 'board', grouping: 'project' },
      { hosts: <UndoHost />, live: true },
    );
    await select('ENG-1');
    await select('ENG-2');
    await focus('ENG-1');
    await command('board:move-left');
    await undo();
    expect(patches(app).map((patch) => [patch.issue, patch.project])).toEqual([
      // In view order, which puts the newer issue first.
      [two.id, APOLLO],
      [one.id, APOLLO],
      [two.id, null],
      [one.id, null],
    ]);
  });
});

describe('under Label grouping', () => {
  const focused = () => document.querySelector('[role="row"][tabindex="0"]');
  const rows = (identifier: string) => copies(identifier).indexOf(focused() as HTMLElement);

  it('comes back from the issue to the copy it was opened from', async () => {
    await open([row(1, { labelIds: [uuid(1), uuid(2)] })], { grouping: 'label' });
    await focus('ENG-1', 1);
    await command('list:open');
    await mounted?.navigate('/team/ENG/issues');
    expect(rows('ENG-1')).toBe(1);
  });

  it('keeps focus on the copy that moved', async () => {
    const one = row(1, { labelIds: [uuid(1), uuid(3)] });
    await open([one, row(2, { labelIds: [uuid(2)] })], { grouping: 'label' }, { live: true });
    await focus('ENG-1', 1);
    // From under Zed onto the Web group: the copies are then Perf and Web.
    await drag(copy('ENG-1', 1), copy('ENG-2'), 200, 200);
    expect(rows('ENG-1')).toBe(1);
  });
});

describe('the column moves on an ungrouped board', () => {
  it('are unavailable, with the reason, and the keys don’t fall through to the browser', async () => {
    await open([row(1)], { layout: 'board', grouping: 'none' });
    await focus('ENG-1');
    expect(mounted?.commands().isAvailable('board:move-right')).toBe(false);
    expect(mounted?.commands().reason('board:move-right')).toBe(GROUP_THE_BOARD);
    const press = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      code: 'ArrowRight',
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    await settle(() => {
      copy('ENG-1').dispatchEvent(press);
    });
    expect(press.defaultPrevented).toBe(true);
    void announcer;
  });
});

describe('a saved view shown as a board', () => {
  const VIEW = uuid(950);
  const board = {
    ...DEFAULT_VIEW_STATE,
    ...manual,
    layout: 'board',
    showEmptyGroups: { list: false, board: true },
  } as const;
  /** A personal view over several teams, or a team's own view, filtered to these statuses. */
  let asked: ComposerRequest | undefined;
  function Composer() {
    useCommand('issue:create', () => {
      asked = takeComposerRequest();
    });
    return null;
  }
  async function openView(issues: Row[], statuses: string[], teamId: string | null) {
    const app = new IssueApp(issues);
    app.views.set([
      {
        id: VIEW,
        model: 'issue',
        name: 'Quiet',
        description: '',
        icon: null,
        color: null,
        scope: teamId === null ? 'personal' : 'team',
        teamId,
        ownerId: ME,
        creatorId: ME,
        filters: { and: [{ field: 'status', op: 'in', value: statuses }] },
        display: board,
      },
    ]);
    live(app);
    mounted = await mountLists(app, `/view/${VIEW}`, <Composer />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    return app;
  }

  it.each([['a team’s', ENG] as const, ['a personal', null] as const])(
    'drags a card to another column in %s view',
    async (_, teamId) => {
      const [one, two] = [row(1), row(2, { statusId: ENG_DOING })];
      const app = await openView([one, two], [ENG_TODO, ENG_DOING], teamId);
      layOut();
      await drag(copy('ENG-1'), null, 340, 100);
      expect(patches(app)).toMatchObject([{ issue: one.id, status: ENG_DOING }]);
    },
  );

  it.each([['a team’s', ENG] as const, ['a personal', null] as const])(
    'moves a card out of %s view by keyboard, and the focus stays on the board',
    async (_, teamId) => {
      const [one, two] = [row(1), row(2)];
      const app = await openView([one, two], [ENG_TODO], teamId);
      await focus('ENG-1');
      await command('board:move-right');
      expect(patches(app)).toMatchObject([{ issue: one.id, status: ENG_DOING }]);
      expect(copies('ENG-1')).toEqual([]);
      expect(document.activeElement?.textContent).toContain('ENG-2');
    },
  );

  it('gives the composer the column’s value from the + of a team’s view', async () => {
    await openView([row(1)], [ENG_TODO], ENG);
    asked = undefined;
    await settle(() =>
      document.querySelector<HTMLElement>('[aria-label="Create issue in In Progress"]')?.click(),
    );
    const request = asked as ComposerRequest | undefined;
    expect(request).toMatchObject({ add: { teamId: ENG, statusId: ENG_DOING } });
  });
});
