// Builders for the ordering and grouping tests (PLAN-020 S2). Plain data, no randomness.
import type {
  DisplayIssue,
  GroupLookups,
  LookupLabel,
  LookupStatus,
  LookupTeam,
  LookupUser,
} from '../../src/issue-groups.js';
import { DEFAULT_VIEW_STATE, type ViewState } from '../../src/view-state.js';

export const NOW = Date.parse('2026-11-30T12:00:00.000Z');

export const issue = (id: string, over: Partial<DisplayIssue> = {}): DisplayIssue => ({
  id,
  teamId: 't1',
  title: id,
  statusId: 's-todo',
  priority: 0,
  assigneeId: null,
  labelIds: [],
  estimate: null,
  dueDate: null,
  sortOrder: 'a0',
  number: 1,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
  completedAt: null,
  canceledAt: null,
  ...over,
});

export const status = (
  id: string,
  name: string,
  category: LookupStatus['category'],
  position: string,
  teamId = 't1',
): LookupStatus => ({ id, name, category, position, teamId });

export const label = (id: string, name: string, over: Partial<LookupLabel> = {}): LookupLabel => ({
  id,
  name,
  teamId: 't1',
  parentId: null,
  isGroup: false,
  exclusive: true,
  archivedAt: null,
  ...over,
});

export const user = (id: string, displayName: string, active = true): LookupUser => ({
  id,
  displayName,
  active,
});

export const team = (id: string, key: string, name = key): LookupTeam => ({ id, key, name });

/** One team's own page (`teamView`), six statuses, no labels or users. */
export function lookups(over: Partial<GroupLookups> = {}): GroupLookups {
  return {
    teamView: true,
    statuses: [
      status('s-backlog', 'Backlog', 'backlog', 'a0'),
      status('s-todo', 'Todo', 'unstarted', 'a0'),
      status('s-progress', 'In Progress', 'started', 'a0'),
      status('s-review', 'In Review', 'started', 'a1'),
      status('s-done', 'Done', 'completed', 'a0'),
      status('s-canceled', 'Canceled', 'canceled', 'a0'),
    ],
    labels: [],
    users: [],
    memberships: [],
    teams: [team('t1', 'ENG')],
    ...over,
  };
}

/** The default view state with some fields changed. */
export const state = (over: Partial<ViewState> = {}): ViewState => ({
  ...DEFAULT_VIEW_STATE,
  ordering: { ...DEFAULT_VIEW_STATE.ordering },
  showEmptyGroups: { ...DEFAULT_VIEW_STATE.showEmptyGroups },
  properties: [...DEFAULT_VIEW_STATE.properties],
  hiddenColumns: {},
  ...over,
});
