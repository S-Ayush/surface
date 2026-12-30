// What a move dispatches (SPEC-020 §3.6, §3.7, SPEC-022 §3.4; AC-10, AC-36), against a fake store.
import { DEFAULT_VIEW_STATE, type ViewState } from '@surface/domain';
import { Issue, Team, TeamMembership, User, WorkflowStatus } from '@surface/domain/model';
import { describe, expect, it } from 'vitest';
import {
  keyboardTarget,
  runMove,
  type MoveCells,
  type MoveEnv,
} from '../src/features/views/move-commands.js';
import { announcer } from '../src/features/issues/announcer.js';

const TEAM = '0192f0c1-7e5a-7b3c-9d4e-000000000001';
const TODO = '0192f0c1-7e5a-7b3c-9d4e-000000000002';
const DONE = '0192f0c1-7e5a-7b3c-9d4e-000000000003';
const ADA = '0192f0c1-7e5a-7b3c-9d4e-000000000004';
const BOB = '0192f0c1-7e5a-7b3c-9d4e-000000000005';

const lanesByUser: ViewState = {
  ...DEFAULT_VIEW_STATE,
  ordering: { field: 'manual', reversed: false },
  grouping: 'status',
  subGrouping: 'assignee',
};

const issue = (id: string, assigneeId: string) => ({
  id,
  teamId: TEAM,
  statusId: TODO,
  assigneeId,
  priority: 0,
  labelIds: [],
  deletedAt: null,
  archivedAt: null,
});

function fakeEnv(state: ViewState, issues = [issue('a', ADA), issue('b', BOB)]) {
  const sent: unknown[] = [];
  const rows = new Map<unknown, { id: string }[]>([
    [Issue, issues],
    [
      WorkflowStatus,
      [
        { id: TODO, teamId: TEAM, name: 'Todo', category: 'unstarted', position: 1 } as never,
        { id: DONE, teamId: TEAM, name: 'Done', category: 'completed', position: 2 } as never,
      ],
    ],
    [
      User,
      [
        { id: ADA, displayName: 'ada', active: true } as never,
        { id: BOB, displayName: 'bob', active: true } as never,
      ],
    ],
    [Team, [{ id: TEAM, key: 'ENG', name: 'Engineering', private: false } as never]],
    [
      TeamMembership,
      [{ teamId: TEAM, userId: ADA } as never, { teamId: TEAM, userId: BOB } as never],
    ],
  ]);
  const dispatch = (
    _op: unknown,
    input: unknown,
    options?: { onResult?: (result: unknown) => void },
  ) => {
    sent.push(input);
    void Promise.resolve().then(() => options?.onResult?.({ status: 'confirmed', skipped: [] }));
    return Promise.resolve({ status: 'confirmed' });
  };
  const ready = {
    pool: {
      get: (model: unknown, id: string) => rows.get(model)?.find((row) => row.id === id),
      all: (model: unknown) => rows.get(model) ?? [],
    },
    dispatch,
  };
  const env = {
    ready,
    store: { dispatch },
    scope: { kind: 'team', teamId: TEAM },
    state,
  } as unknown as MoveEnv;
  return { env, sent };
}

const cells: MoveCells = {
  columns: [
    { key: `id:${TODO}`, name: 'Todo' },
    { key: `id:${DONE}`, name: 'Done' },
  ],
  rows: () => [],
};

describe('moving a selection across swimlanes', () => {
  it('changes the column only: each issue keeps its own lane', () => {
    const { env, sent } = fakeEnv(lanesByUser);
    const items = [
      { id: 'a', identifier: 'ENG-1', from: { columnKey: `id:${TODO}`, laneKey: `id:${ADA}` } },
      { id: 'b', identifier: 'ENG-2', from: { columnKey: `id:${TODO}`, laneKey: `id:${BOB}` } },
    ];
    const target = keyboardTarget('right', cells, items[0]!.from, 'a');
    runMove(env, { ...target!, items });
    expect(JSON.stringify(sent)).toContain(DONE);
    expect(JSON.stringify(sent)).not.toContain('assignee');
  });
});

const from = { columnKey: `id:${TODO}`, laneKey: null };
const to = { columnKey: `id:${DONE}`, laneKey: null };
const flat: ViewState = { ...lanesByUser, subGrouping: 'none' };

interface Sent {
  readonly updates: readonly {
    readonly issue: string;
    readonly position?: { readonly after?: string; readonly before?: string };
  }[];
}

const move = (ids: readonly string[], rows: readonly string[], line: number) => {
  const { env, sent } = fakeEnv(
    flat,
    ids.map((id) => issue(id, ADA)),
  );
  runMove(env, {
    to,
    rows,
    line,
    destination: 'Done',
    items: ids.map((id) => ({ id, identifier: id, from })),
  });
  return sent as Sent[];
};

describe('the block a selection lands as (AC-36)', () => {
  it('never takes a selected row as an anchor', () => {
    // Dropped between `x` and the selected `b`: the anchor below is the next one not moving.
    const [first] = move(['a', 'b'], ['x', 'b', 'y'], 1);
    expect(first?.updates.map((update) => update.position)).toEqual([
      { after: 'x', before: 'y' },
      { after: 'a', before: 'y' },
    ]);
  });

  it('sends a block with nothing above or below it last chunk first, after its first issue', () => {
    const ids = Array.from({ length: 600 }, (_, index) => `i${String(index)}`);
    const sent = move(ids, [], 0);
    expect(sent.map((chunk) => chunk.updates[0]?.issue)).toEqual(['i500', 'i250', 'i0']);
    // The block's first issue keeps its key and is every earlier-sent chunk's anchor.
    expect(sent.map((chunk) => chunk.updates[0]?.position)).toEqual([
      { after: 'i0' },
      { after: 'i0' },
      undefined,
    ]);
    for (const chunk of sent) {
      const own = new Set(chunk.updates.map((update) => update.issue));
      for (const { position } of chunk.updates.slice(1)) {
        expect(own.has(position?.after ?? '')).toBe(true);
      }
    }
  });
});

describe('a move that takes only part of a selection', () => {
  it('says why the others were not moved, and counts none that were already there', async () => {
    const { env } = fakeEnv(flat, [issue('a', ADA), issue('c', ADA)]);
    runMove(env, {
      to,
      rows: [],
      line: 0,
      destination: 'Done',
      items: [
        { id: 'a', identifier: 'ENG-1', from },
        { id: 'gone', identifier: 'ENG-2', from },
        { id: 'c', identifier: 'ENG-3', from },
      ],
    });
    await Promise.resolve();
    expect(announcer.snapshot().text).toContain('ENG-2 was deleted');
  });
});

describe('what a partial move says', () => {
  it('counts the moved out of those that had to move', async () => {
    const there = { ...issue('c', ADA), statusId: DONE };
    // Not a manual order: an issue already there is not repositioned.
    const { env } = fakeEnv({ ...flat, ordering: { field: 'priority', reversed: false } }, [
      issue('a', ADA),
      there,
    ]);
    runMove(env, {
      to,
      rows: ['c'],
      line: 0,
      destination: 'Done',
      items: [
        { id: 'a', identifier: 'ENG-1', from },
        { id: 'gone', identifier: 'ENG-2', from },
        { id: 'c', identifier: 'ENG-3', from: to },
        { id: 'gone too', identifier: 'ENG-4', from },
      ],
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(announcer.snapshot().text).toMatch(/^Moved 1 of 3 issues\. 2 weren't moved: /);
  });
});
