// SPEC-020 AC-2, AC-23 (grouping half), AC-26 (row keys), AC-32 (Team grouping), E13, E17.
import { describe, expect, it } from 'vitest';
import {
  NOW,
  issue,
  label,
  lookups,
  state,
  status,
  team,
  user,
} from '../test/support/display-fixtures.js';
import { groupIssues, rowKey, type DisplayGroup, type DisplayIssue } from './issue-groups.js';

const ids = <I extends DisplayIssue>(group: DisplayGroup<I> | undefined): string[] =>
  (group?.issues ?? []).map((i) => i.id);
const keys = (groups: readonly DisplayGroup<DisplayIssue>[]): string[] => groups.map((g) => g.key);
describe('groupIssues: Status (a team view)', () => {
  it('lists the statuses in workflow order, leaves empty groups out and orders by priority', () => {
    const groups = groupIssues(
      [
        issue('1', { statusId: 's-review', priority: 3 }),
        issue('2', { statusId: 's-done' }),
        issue('3', { statusId: 's-review', priority: 1 }),
        issue('4', { statusId: 's-progress' }),
      ],
      state(),
      lookups(),
      NOW,
    );
    expect(keys(groups)).toEqual(['id:s-progress', 'id:s-review', 'id:s-done']);
    expect(ids(groups[1])).toEqual(['3', '1']);
  });

  it('counts the rows and sums the stored estimates, skipping issues with none', () => {
    const [group] = groupIssues(
      [
        issue('1', { estimate: 3 }),
        issue('2', { estimate: 0 }),
        issue('3'),
        issue('4', { estimate: 8 }),
      ],
      state(),
      lookups(),
      NOW,
    );
    expect(group?.count).toBe(4);
    expect(group?.estimateSum).toBe(11);
  });

  it('leaves out an issue whose status the lookups lack, like statusGroups', () => {
    const groups = groupIssues(
      [issue('1', { statusId: 'gone' }), issue('2')],
      state(),
      lookups(),
      NOW,
    );
    expect(groups.flatMap((g) => ids(g))).toEqual(['2']);
  });

  it('Show empty groups lists every status of the view, in the layout that has it on', () => {
    const on = state({ showEmptyGroups: { list: true, board: false } });
    expect(groupIssues([], on, lookups(), NOW)).toHaveLength(6);
    expect(groupIssues([], { ...on, layout: 'board' }, lookups(), NOW)).toHaveLength(0);
  });

  it('leaves Triage and Duplicate statuses out of the empty groups', () => {
    const l = lookups({
      statuses: [
        ...lookups().statuses,
        status('s-triage', 'Triage', 'triage', 'a0'),
        status('s-dup', 'Duplicate', 'duplicate', 'a0'),
      ],
    });
    const groups = groupIssues([], state({ showEmptyGroups: { list: true, board: true } }), l, NOW);
    expect(keys(groups)).not.toContain('id:s-triage');
    expect(keys(groups)).not.toContain('id:s-dup');
  });
});

describe('groupIssues: named status groups across teams (AC-23)', () => {
  const l = lookups({
    teamView: false,
    teams: [team('t1', 'ENG'), team('t2', 'DES')],
    statuses: [
      status('e-todo', 'Todo', 'unstarted', 'a1', 't1'),
      status('d-todo', 'Todo', 'unstarted', 'a0', 't2'),
      status('e-prog', 'In Progress', 'started', 'a0', 't1'),
      status('d-review', 'In Review', 'started', 'a0', 't2'),
      status('d-done', 'Done', 'completed', 'a0', 't2'),
    ],
  });

  it('merges same-name statuses of one category, ordered by category, lowest position, name', () => {
    const groups = groupIssues(
      [
        issue('1', { statusId: 'e-todo', teamId: 't1' }),
        issue('2', { statusId: 'd-todo', teamId: 't2' }),
        issue('3', { statusId: 'd-review', teamId: 't2' }),
        issue('4', { statusId: 'e-prog', teamId: 't1' }),
        issue('5', { statusId: 'd-done', teamId: 't2' }),
      ],
      state(),
      l,
      NOW,
    );
    expect(keys(groups)).toEqual([
      'status:unstarted:Todo',
      'status:started:In Progress',
      'status:started:In Review',
      'status:completed:Done',
    ]);
    expect(groups[0]?.count).toBe(2);
    expect(groups[0]?.ref).toMatchObject({ type: 'namedStatus', status: { id: 'd-todo' } });
  });

  it('Show empty groups lists one group per status name and category of the view', () => {
    const groups = groupIssues([], state({ showEmptyGroups: { list: true, board: true } }), l, NOW);
    expect(keys(groups)).toEqual([
      'status:unstarted:Todo',
      'status:started:In Progress',
      'status:started:In Review',
      'status:completed:Done',
    ]);
  });

  it('keeps the same name in two categories as two groups', () => {
    const two = lookups({
      teamView: false,
      teams: [team('t1', 'ENG'), team('t2', 'DES')],
      statuses: [
        status('a', 'Review', 'started', 'a0', 't1'),
        status('b', 'Review', 'completed', 'a0', 't2'),
      ],
    });
    const groups = groupIssues(
      [issue('1', { statusId: 'a' }), issue('2', { statusId: 'b' })],
      state(),
      two,
      NOW,
    );
    expect(keys(groups)).toEqual(['status:started:Review', 'status:completed:Review']);
  });
});

describe('groupIssues: Status type', () => {
  it('groups by category whatever the status name, and lists the five when empty', () => {
    const base = state({ grouping: 'statusType' });
    const groups = groupIssues(
      [issue('1', { statusId: 's-review' }), issue('2', { statusId: 's-progress' }), issue('3')],
      base,
      lookups(),
      NOW,
    );
    expect(keys(groups)).toEqual(['value:unstarted', 'value:started']);
    expect(groups[1]?.count).toBe(2);
    expect(
      keys(
        groupIssues([], { ...base, showEmptyGroups: { list: true, board: true } }, lookups(), NOW),
      ),
    ).toEqual([
      'value:backlog',
      'value:unstarted',
      'value:started',
      'value:completed',
      'value:canceled',
    ]);
  });
});

describe('groupIssues: Assignee', () => {
  const l = lookups({
    users: [
      user('u-bob', 'bob'),
      user('u-ada', 'Ada'),
      user('u-cy', 'Cy'),
      user('u-off', 'Off', false),
    ],
    memberships: [
      { teamId: 't1', userId: 'u-bob' },
      { teamId: 't1', userId: 'u-ada' },
      { teamId: 't1', userId: 'u-off' },
    ],
  });
  const base = state({ grouping: 'assignee' });

  it('orders by display name case-insensitively with No assignee last', () => {
    const groups = groupIssues(
      [
        issue('1'),
        issue('2', { assigneeId: 'u-bob' }),
        issue('3', { assigneeId: 'u-ada' }),
        issue('4', { assigneeId: 'u-deleted' }),
      ],
      base,
      l,
      NOW,
    );
    expect(keys(groups)).toEqual(['id:u-ada', 'id:u-bob', 'none']);
    // An assignee the lookups lack reads as no assignee: the issue is not lost.
    expect(ids(groups[2])).toEqual(['1', '4']);
  });

  it('Show empty groups: the team view lists the active members, a multi-team view every active user', () => {
    const on = { ...base, showEmptyGroups: { list: true, board: true } };
    expect(keys(groupIssues([], on, l, NOW))).toEqual(['id:u-ada', 'id:u-bob', 'none']);
    const multi = { ...l, teamView: false, teams: [team('t1', 'ENG'), team('t2', 'DES')] };
    expect(keys(groupIssues([], on, multi, NOW))).toEqual([
      'id:u-ada',
      'id:u-bob',
      'id:u-cy',
      'none',
    ]);
  });

  it('keeps users whose names differ only by case as two groups', () => {
    const twin = lookups({ users: [user('u1', 'Sam'), user('u2', 'sam')] });
    const groups = groupIssues(
      [issue('1', { assigneeId: 'u1' }), issue('2', { assigneeId: 'u2' })],
      base,
      twin,
      NOW,
    );
    expect(keys(groups)).toEqual(['id:u1', 'id:u2']);
  });
});

describe('groupIssues: Priority', () => {
  it('orders Urgent to Low with No priority last, and lists all five when empty', () => {
    const base = state({ grouping: 'priority' });
    const groups = groupIssues(
      [issue('1', { priority: 0 }), issue('2', { priority: 4 }), issue('3', { priority: 1 })],
      base,
      lookups(),
      NOW,
    );
    expect(keys(groups)).toEqual(['value:1', 'value:4', 'none']);
    expect(groups[2]?.name).toBe('No priority');
    expect(
      keys(
        groupIssues([], { ...base, showEmptyGroups: { list: true, board: true } }, lookups(), NOW),
      ),
    ).toEqual(['value:1', 'value:2', 'value:3', 'value:4', 'none']);
  });
});

describe('groupIssues: Label', () => {
  const l = lookups({
    teamView: false,
    teams: [team('t1', 'ENG'), team('t2', 'DES')],
    labels: [
      label('l-bug', 'Bug'),
      label('l-bug-ws', 'Bug', { teamId: null }),
      label('l-front', 'Frontend', { teamId: 't2' }),
      label('l-old', 'Old', { archivedAt: '2026-01-01T00:00:00Z' }),
      label('l-other', 'Other', { teamId: 't3' }),
    ],
  });
  const base = state({ grouping: 'label' });

  it('puts an issue in one group per label, once in a group, with distinct row keys (AC-26)', () => {
    const groups = groupIssues(
      [
        issue('1', { labelIds: ['l-bug', 'l-front'] }),
        // The team and the workspace "Bug" are one group; the issue appears once in it.
        issue('2', { labelIds: ['l-bug', 'l-bug-ws'] }),
        issue('3'),
        issue('4', { labelIds: ['l-deleted'] }),
      ],
      base,
      l,
      NOW,
    );
    expect(keys(groups)).toEqual(['label:Bug', 'label:Frontend', 'none']);
    expect(ids(groups[0])).toEqual(['1', '2']);
    expect(ids(groups[2])).toEqual(['3', '4']);
    const rows = groups.flatMap((g) => g.rows.map((r) => r.key));
    expect(new Set(rows).size).toBe(rows.length);
    expect(rows).toContain(rowKey('label:Bug', '1'));
    expect(rows).toContain(rowKey('label:Frontend', '1'));
    expect(rows.filter((k) => k.endsWith('#1'))).toHaveLength(2);
  });

  it('counts rows, so the counts can sum to more than the issues', () => {
    const groups = groupIssues([issue('1', { labelIds: ['l-bug', 'l-front'] })], base, l, NOW);
    expect(groups.reduce((n, g) => n + g.count, 0)).toBe(2);
  });

  it('Show empty groups: every non-archived label of the view plus No label', () => {
    const groups = groupIssues(
      [],
      { ...base, showEmptyGroups: { list: true, board: true } },
      l,
      NOW,
    );
    expect(keys(groups)).toEqual(['label:Bug', 'label:Frontend', 'none']);
  });

  it('keeps names that differ only by case as two groups, and a label named none apart from No label', () => {
    const odd = lookups({ labels: [label('a', 'bug'), label('b', 'Bug'), label('c', 'none')] });
    const groups = groupIssues(
      [
        issue('1', { labelIds: ['a'] }),
        issue('2', { labelIds: ['b'] }),
        issue('3', { labelIds: ['c'] }),
        issue('4'),
      ],
      base,
      odd,
      NOW,
    );
    expect(keys(groups)).toEqual(['label:Bug', 'label:bug', 'label:none', 'none']);
  });
});

describe('groupIssues: label group', () => {
  const type = label('g-type', 'Type', { isGroup: true, exclusive: false });
  const area = label('g-area', 'Area', { isGroup: true, exclusive: true });
  const l = lookups({
    labels: [
      type,
      area,
      label('t-bug', 'Bug', { parentId: 'g-type' }),
      label('t-feat', 'Feature', { parentId: 'g-type' }),
      label('t-old', 'Old', { parentId: 'g-type', archivedAt: '2026-01-01T00:00:00Z' }),
      label('a-web', 'Web', { parentId: 'g-area' }),
      label('a-api', 'API', { parentId: 'g-area' }),
    ],
  });

  it('lists a multi-select issue in each of its labels, and the rest under "No Type"', () => {
    const groups = groupIssues(
      [issue('1', { labelIds: ['t-bug', 't-feat', 'a-web'] }), issue('2', { labelIds: ['a-web'] })],
      state({ grouping: { labelGroup: 'g-type' } }),
      l,
      NOW,
    );
    expect(keys(groups)).toEqual(['id:t-bug', 'id:t-feat', 'none']);
    expect(groups[2]?.name).toBe('No Type');
    expect(ids(groups[2])).toEqual(['2']);
  });

  it('puts an issue in at most one label of an exclusive group', () => {
    const groups = groupIssues(
      [issue('1', { labelIds: ['a-web', 'a-api'] })],
      state({ grouping: { labelGroup: 'g-area' } }),
      l,
      NOW,
    );
    expect(groups.flatMap((g) => ids(g))).toEqual(['1']);
    expect(keys(groups)).toEqual(['id:a-api']);
  });

  it('matches the group id without case, and Show empty groups skips archived labels', () => {
    const groups = groupIssues(
      [],
      state({
        grouping: { labelGroup: 'G-TYPE' },
        showEmptyGroups: { list: true, board: true },
      }),
      l,
      NOW,
    );
    expect(keys(groups)).toEqual(['id:t-bug', 'id:t-feat', 'none']);
  });

  it('reads a label group the lookups lack as None and keeps every issue', () => {
    const groups = groupIssues([issue('1')], state({ grouping: { labelGroup: 'gone' } }), l, NOW);
    expect(groups.flatMap((g) => ids(g))).toEqual(['1']);
    expect(groups[0]?.ref.type).toBe('none');
  });

  it('merges same-name labels of the group under label:<name>', () => {
    const twin = lookups({
      labels: [
        type,
        label('x1', 'Bug', { parentId: 'g-type' }),
        label('x2', 'Bug', { parentId: 'g-type', teamId: null }),
      ],
    });
    const groups = groupIssues(
      [issue('1', { labelIds: ['x1'] }), issue('2', { labelIds: ['x2'] })],
      state({ grouping: { labelGroup: 'g-type' } }),
      twin,
      NOW,
    );
    expect(keys(groups)).toEqual(['label:Bug']);
    expect(groups[0]?.count).toBe(2);
  });
});

describe('groupIssues: Team (AC-32, E17)', () => {
  const multi = lookups({ teamView: false, teams: [team('t2', 'DES'), team('t1', 'ENG')] });

  it('orders the groups as the lookup gives the teams, not by name', () => {
    const groups = groupIssues(
      [issue('1', { teamId: 't1' }), issue('2', { teamId: 't2' }), issue('3', { teamId: 'tX' })],
      state({ grouping: 'team' }),
      multi,
      NOW,
    );
    expect(keys(groups)).toEqual(['id:t2', 'id:t1']);
  });

  it('reads a stored team grouping as None on a view of one team', () => {
    const groups = groupIssues([issue('1')], state({ grouping: 'team' }), lookups(), NOW);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.ref.type).toBe('none');
  });

  it("Show empty groups lists the view's teams", () => {
    const groups = groupIssues(
      [],
      state({ grouping: 'team', showEmptyGroups: { list: true, board: true } }),
      multi,
      NOW,
    );
    expect(keys(groups)).toEqual(['id:t2', 'id:t1']);
  });
});

describe('groupIssues: None and sub-grouping', () => {
  it('None is one group holding every issue in order', () => {
    const groups = groupIssues(
      [issue('b', { sortOrder: 'a1' }), issue('a', { sortOrder: 'a0' })],
      state({ grouping: 'none', ordering: { field: 'manual', reversed: false } }),
      lookups(),
      NOW,
    );
    expect(groups).toHaveLength(1);
    expect(ids(groups[0])).toEqual(['a', 'b']);
    expect(groups[0]?.subGroups).toBeNull();
  });

  it('builds a second level with the same options; rows live in the leaf, keyed by the path', () => {
    const l = lookups({ users: [user('u1', 'Ada')] });
    const groups = groupIssues(
      [
        issue('1', { priority: 1, assigneeId: 'u1' }),
        issue('2', { priority: 1 }),
        issue('3', { priority: 2, assigneeId: 'u1' }),
      ],
      state({
        grouping: 'priority',
        subGrouping: 'assignee',
        ordering: { field: 'manual', reversed: false },
      }),
      l,
      NOW,
    );
    const urgent = groups[0];
    expect(urgent?.count).toBe(2);
    expect(urgent?.rows).toEqual([]);
    expect(urgent?.subGroups?.map((g) => g.path)).toEqual(['value:1/id:u1', 'value:1/none']);
    expect(urgent?.subGroups?.[0]?.rows.map((r) => r.key)).toEqual(['value:1/id:u1#1']);
  });

  it('reads a sub-grouping equal to the grouping as none', () => {
    const groups = groupIssues(
      [issue('1')],
      state({ grouping: 'status', subGrouping: 'status' }),
      lookups(),
      NOW,
    );
    expect(groups[0]?.subGroups).toBeNull();
  });

  it('Show empty groups also lists every sub-group in every group', () => {
    const groups = groupIssues(
      [issue('1', { priority: 1 })],
      state({
        grouping: 'priority',
        subGrouping: 'statusType',
        showEmptyGroups: { list: true, board: true },
      }),
      lookups(),
      NOW,
    );
    expect(groups).toHaveLength(5);
    for (const g of groups) expect(g.subGroups).toHaveLength(5);
  });

  it('escapes / and # in a path, so a row key has one # and two paths never read the same', () => {
    const l = lookups({ labels: [label('a', 'a/b#c')] });
    const groups = groupIssues(
      [issue('1', { labelIds: ['a'] })],
      state({ grouping: 'label', subGrouping: 'assignee' }),
      l,
      NOW,
    );
    const leaf = groups[0]?.subGroups?.[0];
    expect(leaf?.path).toBe('label:a%2Fb%23c/none');
    expect(leaf?.rows[0]?.key).toBe('label:a%2Fb%23c/none#1');
  });
});

describe('groupIssues: completed window (AC-2)', () => {
  const day = 24 * 3_600_000;
  const at = (ms: number) => new Date(NOW - ms).toISOString();
  const list = [
    issue('open'),
    issue('in', { statusId: 's-done', completedAt: at(day - 1) }),
    issue('edge', { statusId: 's-done', completedAt: at(day) }),
    issue('canceledIn', { statusId: 's-canceled', canceledAt: at(1000) }),
    issue('nodate', { statusId: 's-done' }),
  ];
  const shown = (completedIssues: 'all' | 'pastDay' | 'none') =>
    groupIssues(list, state({ completedIssues, grouping: 'none' }), lookups(), NOW)
      .flatMap((g) => ids(g))
      .sort();

  it('keeps closed issues after now minus the window, strictly, and drops dateless ones', () => {
    expect(shown('pastDay')).toEqual(['canceledIn', 'in', 'open']);
  });

  it('All shows every issue and None shows only the open ones', () => {
    expect(shown('all')).toHaveLength(5);
    expect(shown('none')).toEqual(['open']);
  });
});

describe('groupIssues: scale and purity', () => {
  it('groups 10,000 issues with 3 labels each without losing a row', () => {
    const labels = Array.from({ length: 50 }, (_, i) => label(`l${i}`, `Label ${i}`));
    const many = Array.from({ length: 10_000 }, (_, i) =>
      issue(`i${String(i).padStart(5, '0')}`, {
        labelIds: [`l${i % 50}`, `l${(i * 7) % 50}`, `l${(i * 13) % 50}`],
        sortOrder: `a${i}`,
      }),
    );
    const groups = groupIssues(many, state({ grouping: 'label' }), lookups({ labels }), NOW);
    const rows = groups.flatMap((g) => g.rows);
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
    const distinct = (i: number) => new Set([i % 50, (i * 7) % 50, (i * 13) % 50]).size;
    expect(rows.length).toBe(many.reduce((n, _, i) => n + distinct(i), 0));
  });

  it('does not change its input and gives the same groups for the same arguments', () => {
    const input = [issue('b', { priority: 2 }), issue('a', { priority: 1 })];
    const copy = JSON.parse(JSON.stringify(input)) as typeof input;
    const first = groupIssues(input, state(), lookups(), NOW);
    expect(input).toEqual(copy);
    expect(groupIssues(input, state(), lookups(), NOW)).toEqual(first);
  });
});
