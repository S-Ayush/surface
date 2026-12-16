// PLAN-020 S14 (SPEC-020 §3.3, AC-1, AC-7, AC-26; E27): a view state other than the default as
// list groups and rows. (Not run yet: tests are paused until the end of M2.)
import { DEFAULT_VIEW_STATE, type GroupLookups, type ViewState } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import {
  flattenGroups,
  orderedIssueIds,
  type ListLookups,
  type ListScope,
} from '../src/features/issues/list-model.js';
import {
  buildViewGroups,
  isDefaultViewState,
  type ViewListIssue,
} from '../src/features/issues/view-groups.js';

const TEAM = 'team-1';
const scope: ListScope = { kind: 'team', teamId: TEAM };
const lookups: ListLookups = {
  statuses: [
    { id: 'todo', name: 'Todo', category: 'unstarted', position: 'a0', color: 'gray' },
    { id: 'done', name: 'Done', category: 'completed', position: 'a1', color: 'gray' },
  ],
  teams: new Map([
    [TEAM, { key: 'ENG', estimate: { scale: 'off', extended: false, allowZero: false } }],
  ]),
  labels: new Map([
    ['bug', { name: 'Bug', color: 'red' }],
    ['web', { name: 'Web', color: 'blue' }],
  ]),
  users: new Map(),
  today: '2026-12-16',
};
const label = (id: string, name: string) => ({
  id,
  name,
  teamId: null,
  parentId: null,
  isGroup: false,
  exclusive: false,
  archivedAt: null,
});
const groupLookups: GroupLookups = {
  teamView: true,
  statuses: lookups.statuses.map((s) => ({ ...s, teamId: TEAM })),
  labels: [label('bug', 'Bug'), label('web', 'Web')],
  users: [],
  memberships: [],
  teams: [{ id: TEAM, key: 'ENG', name: 'Engineering' }],
};
const issue = (id: string, statusId: string, labelIds: readonly string[]): ViewListIssue => ({
  id,
  teamId: TEAM,
  number: 1,
  title: id,
  statusId,
  priority: 0,
  assigneeId: null,
  creatorId: 'u',
  labelIds,
  estimate: null,
  dueDate: null,
  archivedAt: null,
  deletedAt: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  sortOrder: 'a0',
  completedAt: null,
  canceledAt: null,
});
const state = (over: Partial<ViewState>): ViewState => ({ ...DEFAULT_VIEW_STATE, ...over });
const now = Date.parse('2026-12-16T00:00:00.000Z');

describe('a list on a view state', () => {
  it('knows the default state', () => {
    expect(isDefaultViewState(state({}))).toBe(true);
    expect(isDefaultViewState(state({ grouping: 'label' }))).toBe(false);
  });

  it('shows an issue with two labels once per label, with different focus ids', () => {
    const groups = buildViewGroups(
      scope,
      [issue('i1', 'todo', ['bug', 'web'])],
      lookups,
      groupLookups,
      state({ grouping: 'label' }),
      now,
    );
    expect(groups.map((group) => group.name)).toEqual(['Bug', 'Web']);
    const rows = flattenGroups(groups, {}).filter((item) => item.kind === 'row');
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((row) => row.id)).size).toBe(2);
    expect(orderedIssueIds(groups)).toEqual(['i1']);
  });

  it('puts sub-group headers at level 2, above their rows', () => {
    const groups = buildViewGroups(
      scope,
      [issue('i1', 'todo', ['bug'])],
      lookups,
      groupLookups,
      state({ grouping: 'status', subGrouping: 'label' }),
      now,
    );
    const items = flattenGroups(groups, {});
    expect(items.map((item) => [item.kind, item.kind === 'header' ? item.level : null])).toEqual([
      ['header', undefined],
      ['header', 2],
      ['row', null],
    ]);
  });

  it('starts a completed status group collapsed and a label group open', () => {
    const byStatus = buildViewGroups(
      scope,
      [issue('i1', 'done', [])],
      lookups,
      groupLookups,
      state({ ordering: { field: 'title', reversed: false } }),
      now,
    );
    expect(flattenGroups(byStatus, {}).map((item) => item.kind)).toEqual(['header']);
    const byLabel = buildViewGroups(
      scope,
      [issue('i1', 'done', ['bug'])],
      lookups,
      groupLookups,
      state({ grouping: 'label' }),
      now,
    );
    expect(flattenGroups(byLabel, {}).map((item) => item.kind)).toEqual(['header', 'row']);
  });
});
