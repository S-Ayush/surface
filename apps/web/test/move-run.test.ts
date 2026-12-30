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

function fakeEnv(state: ViewState) {
  const sent: unknown[] = [];
  const rows = new Map<unknown, { id: string }[]>([
    [Issue, [issue('a', ADA), issue('b', BOB)]],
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
  const dispatch = (_op: unknown, input: unknown) => {
    sent.push(input);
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
