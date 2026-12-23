// PLAN-034 S1, SPEC-034 §4, AC-2: what a projects list filters, groups and orders by.
import { describe, expect, it } from 'vitest';
import { FilterError } from './filter/index.js';
import {
  DEFAULT_PROJECT_VIEW_STATE,
  PROJECT_FILTER_FIELDS,
  ProjectViewStateSchema,
  filterProjects,
  groupProjects,
  projectView,
  readProjectViewState,
  sortProjects,
  type ProjectLookups,
  type ProjectViewRow,
  type ProjectViewState,
} from './project-view.js';

const U1 = '0192f0c1-7e5a-7b3c-9d4e-0000000000a1';
const U2 = '0192f0c1-7e5a-7b3c-9d4e-0000000000a2';
const T1 = '0192f0c1-7e5a-7b3c-9d4e-0000000000b1';
const T2 = '0192f0c1-7e5a-7b3c-9d4e-0000000000b2';
const CTX = { now: Date.parse('2026-12-16T12:00:00Z'), timeZone: 'UTC', me: U1 };

const row = (id: string, fields: Partial<ProjectViewRow> = {}): ProjectViewRow => ({
  id,
  name: id,
  status: 'backlog',
  priority: 0,
  leadId: null,
  leadTeamId: T1,
  memberIds: [],
  teamIds: [T1],
  startDate: null,
  targetDate: null,
  creatorId: U1,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  ...fields,
});

const lookups: ProjectLookups = {
  users: [
    { id: U1, displayName: 'Ada' },
    { id: U2, displayName: 'Bo', deactivated: true },
  ],
  teams: [
    { id: T1, name: 'Engineering' },
    { id: T2, name: 'Design' },
  ],
};
const ids = (rows: readonly { id: string }[]) => rows.map((r) => r.id);

describe('filtering projects', () => {
  const rows = [
    row('a', { status: 'in_progress', leadId: U1, targetDate: '2026-12-20', memberIds: [U2] }),
    row('b', { status: 'completed', teamIds: [T1, T2], priority: 1 }),
    row('c', { status: 'planned', leadId: U2, startDate: '2027-01-05', creatorId: U2 }),
  ];
  const run = (filter: Parameters<typeof filterProjects>[1]) =>
    ids(filterProjects(rows, filter, CTX));

  it('matches on each of the eight fields the spec lists', () => {
    expect(Object.keys(PROJECT_FILTER_FIELDS)).toEqual([
      'status',
      'priority',
      'lead',
      'member',
      'team',
      'startDate',
      'targetDate',
      'creator',
    ]);
    expect(run({ field: 'status', op: 'in', value: ['planned', 'completed'] })).toEqual(['b', 'c']);
    expect(run({ field: 'priority', op: 'gte', value: 1 })).toEqual(['b']);
    expect(run({ field: 'lead', op: 'eq', value: U2 })).toEqual(['c']);
    expect(run({ field: 'lead', op: 'exists', value: false })).toEqual(['b']);
    expect(run({ field: 'member', op: 'in', value: [U2] })).toEqual(['a']);
    expect(run({ field: 'team', op: 'in', value: [T2] })).toEqual(['b']);
    expect(run({ field: 'targetDate', op: 'lt', value: '2027-01-01' })).toEqual(['a']);
    expect(run({ field: 'startDate', op: 'gte', value: '2027-01-01' })).toEqual(['c']);
    expect(run({ field: 'creator', op: 'eq', value: 'me' })).toEqual(['a', 'b']);
  });

  it('combines conditions with and / or', () => {
    expect(
      run({
        or: [
          { field: 'status', op: 'eq', value: 'completed' },
          {
            and: [
              { field: 'lead', op: 'eq', value: U1 },
              { field: 'priority', op: 'eq', value: 0 },
            ],
          },
        ],
      }),
    ).toEqual(['a', 'b']);
  });

  it('refuses a field a project does not have, as the server would', () => {
    expect(() => run({ field: 'title', op: 'eq', value: 'x' })).toThrow(FilterError);
  });
});

describe('ordering projects', () => {
  const order = (
    field: ProjectViewState['ordering']['field'],
    reversed: boolean,
    rows: ProjectViewRow[],
  ) => ids(sortProjects(rows, { field, reversed }));

  it('puts dates earliest first with missing dates last, in both directions', () => {
    const rows = [
      row('none'),
      row('late', { targetDate: '2027-02-01' }),
      row('early', { targetDate: '2026-12-31' }),
    ];
    expect(order('targetDate', false, rows)).toEqual(['early', 'late', 'none']);
    expect(order('targetDate', true, rows)).toEqual(['late', 'early', 'none']);
  });

  it('orders by priority urgent first and no priority last', () => {
    const rows = [row('p0'), row('p4', { priority: 4 }), row('p1', { priority: 1 })];
    expect(order('priority', false, rows)).toEqual(['p1', 'p4', 'p0']);
    expect(order('priority', true, rows)).toEqual(['p0', 'p4', 'p1']);
  });

  it('orders by status in workflow order, and by name ignoring case', () => {
    const rows = [
      row('x', { status: 'completed', name: 'b' }),
      row('y', { status: 'planned', name: 'A' }),
    ];
    expect(order('status', false, rows)).toEqual(['y', 'x']);
    expect(order('name', false, rows)).toEqual(['y', 'x']);
    expect(order('name', true, rows)).toEqual(['x', 'y']);
  });

  it('shows the last updated and last created first', () => {
    const rows = [
      row('old', { updatedAt: '2026-12-01T00:00:00.000Z', createdAt: '2026-11-01T00:00:00.000Z' }),
      row('new', { updatedAt: '2026-12-10T00:00:00.000Z', createdAt: '2026-11-02T00:00:00.000Z' }),
    ];
    expect(order('updatedAt', false, rows)).toEqual(['new', 'old']);
    expect(order('createdAt', false, rows)).toEqual(['new', 'old']);
  });

  it('breaks ties by name, then id, so equal rows never swap', () => {
    const rows = [
      row('b', { name: 'Same' }),
      row('a', { name: 'Same' }),
      row('c', { name: 'Alpha' }),
    ];
    expect(order('priority', false, rows)).toEqual(['c', 'a', 'b']);
  });
});

describe('grouping projects', () => {
  const state = (grouping: ProjectViewState['grouping'], showEmptyGroups = false) => ({
    grouping,
    showEmptyGroups,
  });

  it('groups by status in workflow order and hides empty groups unless asked', () => {
    const rows = [row('a', { status: 'planned' }), row('b', { status: 'backlog' })];
    expect(groupProjects(rows, state('status'), lookups).map((g) => g.key)).toEqual([
      'backlog',
      'planned',
    ]);
    expect(groupProjects(rows, state('status', true), lookups)).toHaveLength(6);
  });

  it('groups by priority, urgent first and No priority last', () => {
    const groups = groupProjects([row('a'), row('b', { priority: 2 })], state('priority'), lookups);
    expect(groups.map((g) => g.name)).toEqual(['High', 'No priority']);
  });

  it('groups by lead by name, keeps a deactivated lead marked and puts No lead last', () => {
    const rows = [row('a', { leadId: U2 }), row('b'), row('c', { leadId: U1 })];
    const groups = groupProjects(rows, state('lead'), lookups);
    expect(groups.map((g) => [g.name, g.deactivated])).toEqual([
      ['Ada', false],
      ['Bo', true],
      ['No lead', false],
    ]);
  });

  it('groups by lead team, so each project is in one group', () => {
    const rows = [row('a', { teamIds: [T1, T2], leadTeamId: T2 }), row('b')];
    const groups = groupProjects(rows, state('team'), lookups);
    expect(groups.map((g) => [g.name, ids(g.rows)])).toEqual([
      ['Design', ['a']],
      ['Engineering', ['b']],
    ]);
  });

  it('makes one group for no grouping, and none for no rows', () => {
    expect(groupProjects([row('a')], state('none'), lookups).map((g) => g.key)).toEqual(['all']);
    expect(groupProjects([], state('none'), lookups)).toEqual([]);
  });
});

describe('the projects page pipeline', () => {
  const rows = [
    row('open', { status: 'in_progress', targetDate: '2026-12-31' }),
    row('done', { status: 'completed' }),
    row('stopped', { status: 'canceled' }),
  ];

  it('hides Completed and Canceled by default, grouped by status and ordered by target date', () => {
    const groups = projectView(rows, null, DEFAULT_PROJECT_VIEW_STATE, lookups, CTX);
    expect(groups.map((g) => [g.key, ids(g.rows)])).toEqual([['in_progress', ['open']]]);
  });

  it('shows them when asked, and applies the filter first', () => {
    const state = { ...DEFAULT_PROJECT_VIEW_STATE, showClosed: true };
    expect(ids(projectView(rows, null, state, lookups, CTX).flatMap((g) => g.rows))).toEqual([
      'open',
      'done',
      'stopped',
    ]);
    const filtered = projectView(
      rows,
      { field: 'status', op: 'eq', value: 'completed' },
      state,
      lookups,
      CTX,
    );
    expect(filtered.map((g) => g.key)).toEqual(['completed']);
  });
});

describe('the project view state', () => {
  it('accepts the default and refuses unknown fields or values', () => {
    expect(ProjectViewStateSchema.safeParse(DEFAULT_PROJECT_VIEW_STATE).success).toBe(true);
    expect(
      ProjectViewStateSchema.safeParse({ ...DEFAULT_PROJECT_VIEW_STATE, extra: 1 }).success,
    ).toBe(false);
    expect(
      ProjectViewStateSchema.safeParse({ ...DEFAULT_PROJECT_VIEW_STATE, grouping: 'label' })
        .success,
    ).toBe(false);
    expect(
      ProjectViewStateSchema.safeParse({
        ...DEFAULT_PROJECT_VIEW_STATE,
        properties: ['lead', 'lead'],
      }).success,
    ).toBe(false);
  });

  it('reads a damaged value field by field, falling back to the default of each', () => {
    expect(readProjectViewState(null)).toEqual(DEFAULT_PROJECT_VIEW_STATE);
    expect(readProjectViewState({ grouping: 'lead', ordering: 'nope', showClosed: true })).toEqual({
      ...DEFAULT_PROJECT_VIEW_STATE,
      grouping: 'lead',
      showClosed: true,
    });
  });
});
