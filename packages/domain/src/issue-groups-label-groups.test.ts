// SPEC-020 §3.3, §4.1, AC-23 (user decisions 2026-12-01): a Label group grouping combines the label
// groups of exactly the same name that the view's teams or the workspace own, on a view of several
// teams and on a team's own page alike (never another team's group). Every test issue carries only
// labels of its own team or the workspace (INV-06) and a status of its own team.
import { describe, expect, it } from 'vitest';
import {
  NOW,
  issue,
  label,
  lookups,
  state,
  status,
  team,
} from '../test/support/display-fixtures.js';
import {
  groupIssues,
  type DisplayGroup,
  type DisplayIssue,
  type GroupLookups,
  type LookupLabel,
} from './issue-groups.js';

const keys = (groups: readonly DisplayGroup<DisplayIssue>[]): string[] => groups.map((g) => g.key);
const idsOf = (group: DisplayGroup<DisplayIssue> | undefined): string[] =>
  (group?.issues ?? []).map((i) => i.id);
const column = (groups: readonly DisplayGroup<DisplayIssue>[], key: string) =>
  groups.find((g) => g.key === key);
/** The columns in order, each with the ids of its issues in order. */
const columnsOf = (groups: readonly DisplayGroup<DisplayIssue>[]) =>
  groups.map((g) => [g.key, idsOf(g)] as const);
/** The ids of the groups and labels each column's `ref` names, sorted, so order and the saved group don't count. */
const refIds = (groups: readonly DisplayGroup<DisplayIssue>[]) =>
  groups.map((g) =>
    g.ref.type === 'labelGroup'
      ? [g.key, g.ref.groups.map((x) => x.id).sort(), g.ref.labels.map((x) => x.id).sort()]
      : [g.key],
  );
/** A group has no sub-grouping when `subGroups` is null (never undefined). */
const noSubGroups = (groups: readonly DisplayGroup<DisplayIssue>[]): boolean =>
  groups.every((g) => g.subGroups === null);

/** Each team has its own status, as in the real workspace. */
const STATUS_OF: Readonly<Record<string, string>> = {
  t1: 's-todo',
  t2: 's2-todo',
  t3: 's3-todo',
  p1: 's-p1',
};
const STATUSES = [
  status('s-todo', 'Todo', 'unstarted', 'a0', 't1'),
  status('s2-todo', 'Todo', 'unstarted', 'a0', 't2'),
  status('s3-todo', 'Todo', 'unstarted', 'a0', 't3'),
  status('s-p1', 'Todo', 'unstarted', 'a0', 'p1'),
];
const inTeam = (id: string, teamId: string, labelIds: readonly string[] = []): DisplayIssue =>
  issue(id, { teamId, statusId: STATUS_OF[teamId] ?? 's-todo', labelIds: [...labelIds] });

// "Type" in three scopes (no scope has two groups of one name): ENG (single choice), DES
// (multiple choice) and the workspace (single choice).
const core: LookupLabel[] = [
  label('g-a', 'Type', { teamId: 't1', isGroup: true, exclusive: true }),
  label('a-bug', 'Bug', { teamId: 't1', parentId: 'g-a' }),
  label('a-feat', 'Feature', { teamId: 't1', parentId: 'g-a' }),
  label('g-b', 'Type', { teamId: 't2', isGroup: true, exclusive: false }),
  label('b-bug', 'Bug', { teamId: 't2', parentId: 'g-b' }),
  label('b-chore', 'Chore', { teamId: 't2', parentId: 'g-b' }),
  label('g-w', 'Type', { teamId: null, isGroup: true, exclusive: true }),
  label('w-bug', 'Bug', { teamId: null, parentId: 'g-w' }),
  label('w-docs', 'Docs', { teamId: null, parentId: 'g-w' }),
];

const several = (labels: readonly LookupLabel[] = core): GroupLookups =>
  lookups({
    teamView: false,
    statuses: STATUSES,
    teams: [team('t1', 'ENG'), team('t2', 'DES')],
    labels: [...labels],
  });

const byType = (over = {}) => state({ grouping: { labelGroup: 'g-a' }, ...over });

// An issue only carries labels of its own team or the workspace (INV-06).
const list = [
  inTeam('i1', 't1', ['a-bug', 'w-bug']),
  inTeam('i2', 't1', ['a-bug', 'a-feat']),
  inTeam('i3', 't2', ['b-bug', 'b-chore']),
  inTeam('i4', 't2', ['b-chore', 'w-docs']),
  inTeam('i5', 't1'),
  inTeam('i6', 't1', ['not-a-label']),
  inTeam('i7', 't1', ['a-feat']),
];

describe('groupIssues: label groups of the same name are combined', () => {
  it('gives one column per label name across the groups of every team and the workspace', () => {
    const groups = groupIssues(list, byType(), several(), NOW);
    expect(keys(groups)).toEqual([
      'label:Bug',
      'label:Chore',
      'label:Docs',
      'label:Feature',
      'none',
    ]);
    expect(groups.at(-1)?.name).toBe('No Type');
  });

  it('puts an issue once in a column however many groups give it', () => {
    const groups = groupIssues(list, byType(), several(), NOW);
    expect(idsOf(column(groups, 'label:Bug'))).toEqual(['i1', 'i2', 'i3']);
  });

  it('applies the one-label rule to each group alone, and lists an issue under several groups', () => {
    const groups = groupIssues(list, byType(), several(), NOW);
    // i2 has two labels of ENG's single-choice group: it shows under the first in order (Bug).
    expect(idsOf(column(groups, 'label:Feature'))).toEqual(['i7']);
    // i3 has two labels of DES's multiple-choice group: both columns.
    expect(idsOf(column(groups, 'label:Chore'))).toEqual(['i3', 'i4']);
    // i4 has labels of two different groups (DES and the workspace): two columns.
    expect(idsOf(column(groups, 'label:Docs'))).toEqual(['i4']);
  });

  it('puts an issue in "No Type" only when it has none of the combined labels', () => {
    const groups = groupIssues(list, byType(), several(), NOW);
    expect(idsOf(column(groups, 'none'))).toEqual(['i5', 'i6']);
  });

  it('does not combine groups whose names differ only by case', () => {
    const labels = [
      core[0],
      core[1],
      label('g-x', 'type', { teamId: 't2', isGroup: true }),
      label('x-bug', 'Bug', { teamId: 't2', parentId: 'g-x' }),
    ].filter((l): l is LookupLabel => l !== undefined);
    const groups = groupIssues(
      [inTeam('1', 't2', ['x-bug']), inTeam('2', 't1', ['a-bug'])],
      byType(),
      several(labels),
      NOW,
    );
    expect(idsOf(column(groups, 'label:Bug'))).toEqual(['2']);
    expect(idsOf(column(groups, 'none'))).toEqual(['1']);
    const ref = column(groups, 'label:Bug')?.ref;
    expect(ref?.type === 'labelGroup' ? ref.groups.map((g) => g.id) : []).toEqual(['g-a']);
  });

  it('keeps label names that differ only by case as two columns', () => {
    // `Bug` and `bug` can't share a group (SPEC-010 §4.2), so they sit in different teams' groups.
    const labels = [
      ...core.filter((l) => l.id !== 'b-bug'),
      label('b-lower', 'bug', { teamId: 't2', parentId: 'g-b' }),
    ];
    const groups = groupIssues(
      [inTeam('1', 't2', ['b-lower']), inTeam('2', 't1', ['a-bug'])],
      byType(),
      several(labels),
      NOW,
    );
    expect(keys(groups)).toEqual(['label:Bug', 'label:bug']); // separate, as plain Label grouping
  });

  it('gives the chosen group first and every combined label to the header and the drop', () => {
    const groups = groupIssues(list, byType(), several(), NOW);
    const ref = column(groups, 'label:Bug')?.ref;
    if (ref?.type !== 'labelGroup') throw new Error('expected a label group column');
    expect(ref.group.id).toBe('g-a');
    expect(ref.groups.map((g) => g.id)).toEqual(['g-a', 'g-b', 'g-w']);
    expect(ref.labels.map((l) => l.id)).toEqual(['a-bug', 'b-bug', 'w-bug']);
    expect(ref.labels.every((l) => !l.isGroup)).toBe(true);
    expect(ref.label?.id).toBe('a-bug');
  });
});

describe('groupIssues: combined label groups keep their keys', () => {
  it('uses label:<name> on a view of several teams even when only one label has the name', () => {
    const only = core.filter((l) => l.id === 'g-a' || l.parentId === 'g-a');
    const groups = groupIssues(list, byType(), several(only), NOW);
    expect(keys(groups)).toEqual(['label:Bug', 'label:Feature', 'none']);
  });

  it('keeps every key when a group of the same name is added in another team', () => {
    const before = keys(
      groupIssues(
        [inTeam('1', 't1', ['a-bug', 'a-feat'])],
        byType(),
        several(core.filter((l) => l.id === 'g-a' || l.parentId === 'g-a')),
        NOW,
      ),
    );
    const after = keys(
      groupIssues([inTeam('1', 't1', ['a-bug', 'a-feat'])], byType(), several(), NOW),
    );
    expect(after).toEqual(before);
  });
});

describe('groupIssues: combined label groups only use groups of the view or the workspace', () => {
  const hidden: LookupLabel[] = [
    label('g-h', 'Type', { teamId: 't3', isGroup: true }),
    label('h-bug', 'Bug', { teamId: 't3', parentId: 'g-h' }),
    label('h-secret', 'Secret', { teamId: 't3', parentId: 'g-h' }),
  ];
  // An issue of a team outside the view is left out, so its labels never show.
  const withHidden = [...list, inTeam('ih', 't3', ['h-secret', 'h-bug'])];

  it('gives the result of a replica that holds no group of a team outside the view', () => {
    const without = groupIssues(withHidden, byType(), several(), NOW);
    const withIt = groupIssues(withHidden, byType(), several([...core, ...hidden]), NOW);
    expect(withIt).toEqual(without);
    expect(JSON.stringify(withIt)).not.toContain('Secret');
  });

  it('goes back to Status when the saved group is gone, even if another group has its name', () => {
    const gone = core.filter((l) => l.id !== 'g-a' && l.parentId !== 'g-a');
    const groups = groupIssues(list, byType(), several(gone), NOW);
    const status = groupIssues(list, state({ grouping: 'status' }), several(gone), NOW);
    expect(groups).toEqual(status);
  });

  it('keeps the grouping when the saved group moves to the workspace and keeps its id', () => {
    // The workspace already has a "Type" group in `core`, and two groups of one name can't both be
    // there (SPEC-010): this workspace has only the moved one.
    const moved = core
      .filter((l) => l.id !== 'g-w' && l.parentId !== 'g-w')
      .map((l) => (l.id === 'g-a' || l.parentId === 'g-a' ? { ...l, teamId: null } : l));
    const groups = groupIssues(list, byType(), several(moved), NOW);
    expect(keys(groups)).toEqual(['label:Bug', 'label:Chore', 'label:Feature', 'none']);
    expect(column(groups, 'label:Bug')?.ref.type).toBe('labelGroup');
    expect(idsOf(column(groups, 'label:Bug'))).toEqual(['i1', 'i2', 'i3']);
  });

  it('goes back to Status when the saved id is an ordinary label, not a group', () => {
    const groups = groupIssues(list, state({ grouping: { labelGroup: 'a-bug' } }), several(), NOW);
    expect(groups).toEqual(groupIssues(list, state({ grouping: 'status' }), several(), NOW));
  });
});

describe('groupIssues: combined label groups and archived labels', () => {
  const withArchived = [
    ...core,
    label('b-0', 'Docs', { teamId: 't2', parentId: 'g-b', archivedAt: '2026-01-01T00:00:00Z' }),
    label('a-old', 'Old', { teamId: 't1', parentId: 'g-a', archivedAt: '2026-01-01T00:00:00Z' }),
  ];

  it("shows an issue that has only an archived label in that label's column", () => {
    const groups = groupIssues(
      [inTeam('1', 't1', ['a-old'])],
      byType(),
      several(withArchived),
      NOW,
    );
    expect(idsOf(column(groups, 'label:Old'))).toEqual(['1']);
  });

  it('lists one column per name that is not archived when Show empty groups is on', () => {
    const groups = groupIssues(
      [],
      byType({ showEmptyGroups: { list: true, board: true } }),
      several(withArchived),
      NOW,
    );
    expect(keys(groups)).toEqual([
      'label:Bug',
      'label:Chore',
      'label:Docs',
      'label:Feature',
      'none',
    ]);
  });

  it('shows a live label as the chip, even when an archived one has the lowest id', () => {
    const groups = groupIssues(
      [],
      byType({ showEmptyGroups: { list: true, board: true } }),
      several(withArchived),
      NOW,
    );
    const ref = column(groups, 'label:Docs')?.ref;
    expect(ref?.type === 'labelGroup' ? ref.label?.id : undefined).toBe('w-docs');
    expect(ref?.type === 'labelGroup' ? ref.labels.map((l) => l.id) : []).toEqual([
      'b-0',
      'w-docs',
    ]);
  });
});

describe('groupIssues: combined label groups as a sub-grouping', () => {
  it('gives each status group the combined columns, with unique row keys', () => {
    const groups = groupIssues(
      list,
      state({ grouping: 'status', subGrouping: { labelGroup: 'g-a' } }),
      several(),
      NOW,
    );
    const todo = groups[0];
    expect(todo?.subGroups?.map((g) => g.key)).toEqual([
      'label:Bug',
      'label:Chore',
      'label:Docs',
      'label:Feature',
      'none',
    ]);
    const rows = (todo?.subGroups ?? []).flatMap((g) => g.rows.map((r) => r.key));
    expect(new Set(rows).size).toBe(rows.length);
  });
});

describe('groupIssues: a sub-grouping that is a combined label group reads as None', () => {
  const sub = (grouping: string, subGrouping: string, lookup = several()) =>
    groupIssues(
      list,
      state({ grouping: { labelGroup: grouping }, subGrouping: { labelGroup: subGrouping } }),
      lookup,
      NOW,
    );

  it("gives no sub-groups when the sub-grouping has the grouping's name, in both directions", () => {
    for (const [a, b] of [
      ['g-a', 'g-b'],
      ['g-b', 'g-a'],
      ['g-a', 'g-w'],
      ['g-w', 'g-b'],
    ] as const) {
      expect(noSubGroups(sub(a, b))).toBe(true);
    }
  });

  it('compares group ids without case', () => {
    expect(noSubGroups(sub('G-A', 'g-B'))).toBe(true);
    expect(sub('g-a', 'G-B')).toEqual(sub('g-a', 'g-b'));
  });

  it('is not affected by a group the lookups never had', () => {
    // A hidden team's group isn't in the lookups, so a sub-grouping by it is a missing group.
    expect(sub('g-a', 'g-h')).toEqual(sub('g-a', 'gone'));
  });

  it('keeps a sub-grouping by a group with another name', () => {
    const other = [...core, label('g-s', 'Size', { teamId: 't1', isGroup: true })];
    const groups = groupIssues(
      list,
      state({ grouping: { labelGroup: 'g-a' }, subGrouping: { labelGroup: 'g-s' } }),
      several(other),
      NOW,
    );
    expect(groups.some((g) => g.subGroups !== null)).toBe(true);
  });

  it('turns a missing sub-grouping group into Status, and both missing into Status and None', () => {
    const missing = groupIssues(
      list,
      state({ grouping: { labelGroup: 'g-a' }, subGrouping: { labelGroup: 'gone' } }),
      several(),
      NOW,
    );
    const status = groupIssues(
      list,
      state({ grouping: { labelGroup: 'g-a' }, subGrouping: 'status' }),
      several(),
      NOW,
    );
    expect(missing).toEqual(status);
    const both = groupIssues(
      list,
      state({ grouping: { labelGroup: 'x' }, subGrouping: { labelGroup: 'y' } }),
      several(),
      NOW,
    );
    expect(both).toEqual(groupIssues(list, state({ grouping: 'status' }), several(), NOW));
  });

  it('finds a sub-grouping group whose saved id is upper case', () => {
    const upper = groupIssues(
      list,
      state({ grouping: 'status', subGrouping: { labelGroup: 'G-W' } }),
      several(),
      NOW,
    );
    expect(upper).toEqual(
      groupIssues(
        list,
        state({ grouping: 'status', subGrouping: { labelGroup: 'g-w' } }),
        several(),
        NOW,
      ),
    );
  });
});

describe('groupIssues: names that are properties of Object', () => {
  it('keeps a label group and a label both called __proto__ as ordinary columns', () => {
    const labels = [
      label('g-p', '__proto__', { teamId: 't1', isGroup: true }),
      label('p-1', '__proto__', { teamId: 't1', parentId: 'g-p' }),
      label('g-q', '__proto__', { teamId: 't2', isGroup: true }),
      label('q-1', '__proto__', { teamId: 't2', parentId: 'g-q' }),
    ];
    const groups = groupIssues(
      [inTeam('1', 't1', ['p-1']), inTeam('2', 't2', ['q-1'])],
      state({ grouping: { labelGroup: 'g-p' } }),
      several(labels),
      NOW,
    );
    expect(keys(groups)).toEqual(['label:__proto__']);
    expect(idsOf(groups[0])).toEqual(['1', '2']);
    expect(groups[0]?.name).toBe('__proto__');
  });
});

describe('groupIssues: scale with combined label groups', () => {
  it('merges 20 teams of 50 labels into 50 columns without losing a row', () => {
    const teamIds = Array.from({ length: 20 }, (_, t) => `t${t}`);
    const labels = teamIds.flatMap((teamId) => [
      label(`g-${teamId}`, 'Type', { teamId, isGroup: true, exclusive: false }),
      ...Array.from({ length: 50 }, (_, n) =>
        label(`${teamId}-l${n}`, `Label ${n}`, { teamId, parentId: `g-${teamId}` }),
      ),
    ]);
    const lookup = lookups({
      teamView: false,
      statuses: teamIds.map((id) => status(`s-${id}`, 'Todo', 'unstarted', 'a0', id)),
      teams: teamIds.map((id) => team(id, id.toUpperCase())),
      labels,
    });
    const many = Array.from({ length: 10_000 }, (_, i) => {
      const teamId = teamIds[i % 20] ?? 't0';
      return issue(`i${String(i).padStart(5, '0')}`, {
        teamId,
        statusId: `s-${teamId}`,
        labelIds: [
          `${teamId}-l${i % 50}`,
          `${teamId}-l${(i * 7) % 50}`,
          `${teamId}-l${(i * 13) % 50}`,
        ],
        sortOrder: `a${i}`,
      });
    });
    const groups = groupIssues(many, state({ grouping: { labelGroup: 'g-t0' } }), lookup, NOW);
    // The columns follow the label names, not the 1,000 labels or the 20 groups.
    expect(groups).toHaveLength(50);
    const rows = groups.flatMap((g) => g.rows);
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
    const distinct = (i: number) => new Set([i % 50, (i * 7) % 50, (i * 13) % 50]).size;
    expect(rows.length).toBe(many.reduce((n, _, i) => n + distinct(i), 0));
  });
});

describe("groupIssues: a team's own page combines the team's group with the workspace's", () => {
  // ENG's page: ENG's "Type" (single choice), the workspace's "Type" (multiple choice) and DES's
  // "Type", which is in the lookups but is no team of this page and is never combined in.
  const own: LookupLabel[] = [
    label('g-a', 'Type', { teamId: 't1', isGroup: true, exclusive: true }),
    label('a-bug', 'Bug', { teamId: 't1', parentId: 'g-a' }),
    label('a-feat', 'Feature', { teamId: 't1', parentId: 'g-a' }),
    label('g-w', 'Type', { teamId: null, isGroup: true, exclusive: false }),
    label('w-bug', 'Bug', { teamId: null, parentId: 'g-w' }),
    label('w-docs', 'Docs', { teamId: null, parentId: 'g-w' }),
    label('w-feat', 'Feature', { teamId: null, parentId: 'g-w' }),
    label('g-b', 'Type', { teamId: 't2', isGroup: true, exclusive: false }),
    label('b-bug', 'Bug', { teamId: 't2', parentId: 'g-b' }),
    label('b-chore', 'Chore', { teamId: 't2', parentId: 'g-b' }),
  ];
  const page = (labels: readonly LookupLabel[] = own): GroupLookups =>
    lookups({
      teamView: true,
      statuses: STATUSES,
      teams: [team('t1', 'ENG')],
      labels: [...labels],
    });
  const group = (saved: string, labels: readonly LookupLabel[] = own, issues = pageIssues) =>
    groupIssues(issues, state({ grouping: { labelGroup: saved } }), page(labels), NOW);
  const pageIssues = [
    inTeam('i1', 't1', ['a-bug', 'w-bug']), // the same name in both groups: one column
    inTeam('i2', 't1', ['a-bug', 'a-feat']), // two of the exclusive group: one column
    inTeam('i3', 't1', ['w-bug', 'w-docs']), // two of the multiple-choice group: both
    inTeam('i4', 't1', ['a-feat', 'w-docs']), // one label of each group: both columns
    inTeam('i5', 't1'),
  ];

  it('gives one label:<name> column per name across the two groups, never ids', () => {
    const groups = group('g-a');
    expect(keys(groups)).toEqual(['label:Bug', 'label:Docs', 'label:Feature', 'none']);
    expect(idsOf(column(groups, 'label:Bug'))).toEqual(['i1', 'i2', 'i3']);
    expect(idsOf(column(groups, 'label:Docs'))).toEqual(['i3', 'i4']);
    expect(idsOf(column(groups, 'label:Feature'))).toEqual(['i4']);
    expect(idsOf(column(groups, 'none'))).toEqual(['i5']);
  });

  it('gives the same columns whichever of the two groups is saved', () => {
    // Not `toEqual` on the groups: `ref.group` is the saved group and `ref.groups` lists it first.
    const fromTeam = group('g-a');
    const fromWorkspace = group('g-w');
    expect(columnsOf(fromWorkspace)).toEqual(columnsOf(fromTeam));
    expect(refIds(fromWorkspace)).toEqual(refIds(fromTeam));
    expect(refIds(fromTeam).find(([key]) => key === 'label:Bug')).toEqual([
      'label:Bug',
      ['g-a', 'g-w'],
      ['a-bug', 'w-bug'],
    ]);
  });

  it("never uses another team's group, even one of the same name that the lookups hold", () => {
    const groups = group('g-a');
    const ref = column(groups, 'label:Bug')?.ref;
    expect(ref?.type === 'labelGroup' ? ref.groups.map((g) => g.id) : []).toEqual(['g-a', 'g-w']);
    expect(ref?.type === 'labelGroup' ? ref.labels.map((l) => l.id) : []).toEqual([
      'a-bug',
      'w-bug',
    ]);
    expect(keys(groups)).not.toContain('label:Chore');
  });

  it('works with only the team group, or only the workspace group, in the lookups', () => {
    const teamOnly = own.filter((l) => l.id === 'g-a' || l.parentId === 'g-a');
    expect(keys(group('g-a', teamOnly))).toEqual(['label:Bug', 'label:Feature', 'none']);
    const workspaceOnly = own.filter((l) => l.id === 'g-w' || l.parentId === 'g-w');
    // Only this test needs an issue with the workspace's Feature label.
    const withFeature = [...pageIssues, inTeam('i6', 't1', ['w-feat'])];
    expect(keys(group('g-w', workspaceOnly, withFeature))).toEqual([
      'label:Bug',
      'label:Docs',
      'label:Feature',
      'none',
    ]);
  });

  it('keeps a key when the workspace gains or loses a group of the same name', () => {
    const teamOnly = own.filter((l) => l.id === 'g-a' || l.parentId === 'g-a');
    const one = [inTeam('1', 't1', ['a-bug'])];
    expect(keys(group('g-a', own, one))).toEqual(keys(group('g-a', teamOnly, one)));
  });

  it('does not combine groups whose names differ only by case', () => {
    const lower = own.map((l) => (l.id === 'g-w' ? { ...l, name: 'type' } : l));
    const groups = group('g-a', lower);
    expect(idsOf(column(groups, 'label:Docs'))).toEqual([]);
    expect(keys(groups)).toEqual(['label:Bug', 'label:Feature', 'none']);
    expect(idsOf(column(groups, 'none'))).toEqual(['i3', 'i5']);
  });

  it('applies the one-label rule to each group alone', () => {
    // g-a is single choice, g-w multiple choice: i2 takes one column, i3 takes two.
    const groups = group('g-a');
    expect(groups.filter((g) => g.issues.some((i) => i.id === 'i2')).map((g) => g.key)).toEqual([
      'label:Bug',
    ]);
    expect(groups.filter((g) => g.issues.some((i) => i.id === 'i3')).map((g) => g.key)).toEqual([
      'label:Bug',
      'label:Docs',
    ]);
  });

  it("combines a private team's page the same way, and never reads another team's group", () => {
    const privateTeam = lookups({
      teamView: true,
      statuses: STATUSES,
      teams: [team('p1', 'SEC')],
      labels: [
        label('g-p', 'Type', { teamId: 'p1', isGroup: true }),
        label('p-bug', 'Bug', { teamId: 'p1', parentId: 'g-p' }),
        label('g-w', 'Type', { teamId: null, isGroup: true }),
        label('w-bug', 'Bug', { teamId: null, parentId: 'g-w' }),
        label('w-docs', 'Docs', { teamId: null, parentId: 'g-w' }),
        label('g-b', 'Type', { teamId: 't2', isGroup: true }),
        label('b-chore', 'Chore', { teamId: 't2', parentId: 'g-b' }),
      ],
    });
    const groups = groupIssues(
      [inTeam('1', 'p1', ['p-bug', 'w-docs']), inTeam('2', 'p1')],
      state({ grouping: { labelGroup: 'g-p' } }),
      privateTeam,
      NOW,
    );
    expect(columnsOf(groups)).toEqual([
      ['label:Bug', ['1']],
      ['label:Docs', ['1']],
      ['none', ['2']],
    ]);
    expect(JSON.stringify(groups)).not.toContain('Chore');
  });

  it('goes back to Status when the saved group is deleted or not visible, whatever else has its name', () => {
    const gone = own.filter((l) => l.id !== 'g-a' && l.parentId !== 'g-a');
    expect(group('g-a', gone)).toEqual(
      groupIssues(pageIssues, state({ grouping: 'status' }), page(gone), NOW),
    );
  });

  it('reads a sub-grouping by the other combined group as None, in both directions', () => {
    for (const [top, below] of [
      ['g-a', 'g-w'],
      ['g-w', 'G-A'],
    ] as const) {
      const groups = groupIssues(
        pageIssues,
        state({ grouping: { labelGroup: top }, subGrouping: { labelGroup: below } }),
        page(),
        NOW,
      );
      expect(noSubGroups(groups)).toBe(true);
    }
  });

  it('keeps a sub-grouping by a group of another name', () => {
    const withSize = [...own, label('g-s', 'Size', { teamId: 't1', isGroup: true })];
    const groups = groupIssues(
      pageIssues,
      state({ grouping: { labelGroup: 'g-a' }, subGrouping: { labelGroup: 'g-s' } }),
      page(withSize),
      NOW,
    );
    expect(groups.some((g) => g.subGroups !== null)).toBe(true);
  });

  it('gives each status group the combined columns when it is the sub-grouping', () => {
    const groups = groupIssues(
      pageIssues,
      state({ grouping: 'status', subGrouping: { labelGroup: 'g-a' } }),
      page(),
      NOW,
    );
    expect(groups[0]?.subGroups?.map((g) => g.key)).toEqual([
      'label:Bug',
      'label:Docs',
      'label:Feature',
      'none',
    ]);
  });
});

describe("groupIssues: a saved group outside the view's teams goes back to Status", () => {
  // The user's choice of 2026-12-01 (SPEC-020 §3.3, §4.1, E12): a saved group counts only if it is
  // the workspace's or its team is in `lookups.teams`. The lookups hold t3's groups, as a replica
  // of a person who can see t3 would, but t3 is not in the view.
  const outside: LookupLabel[] = [
    label('g-x', 'Type', { teamId: 't3', isGroup: true }),
    label('x-bug', 'Bug', { teamId: 't3', parentId: 'g-x' }),
    label('x-hidden', 'Hidden', { teamId: 't3', parentId: 'g-x' }),
    label('g-y', 'Area', { teamId: 't3', isGroup: true }),
    label('y-web', 'Web', { teamId: 't3', parentId: 'g-y' }),
  ];
  const withOutside = (labels: readonly LookupLabel[] = core) => several([...labels, ...outside]);
  const grouped = (grouping: string, subGrouping: string | null = null, lookup = withOutside()) =>
    groupIssues(
      list,
      state({
        grouping: { labelGroup: grouping },
        ...(subGrouping === null ? {} : { subGrouping: { labelGroup: subGrouping } }),
      }),
      lookup,
      NOW,
    );
  const asStatus = (lookup = withOutside(), sub: 'none' | 'status' = 'none') =>
    groupIssues(list, state({ grouping: 'status', subGrouping: sub }), lookup, NOW);

  it('uses Status, even when groups of the same name are in the view', () => {
    expect(grouped('g-x')).toEqual(asStatus());
  });

  it('finds the saved id without case, so upper case goes back to Status too', () => {
    expect(grouped('G-Y')).toEqual(asStatus());
    expect(grouped('G-X')).toEqual(asStatus());
  });

  it('gives the result of a deleted group', () => {
    const deleted = several(core);
    expect(grouped('g-y')).toEqual(grouped('g-y', null, deleted));
    expect(grouped('g-x')).toEqual(grouped('g-x', null, deleted));
  });

  it('lists no column or name of the other team, even with Show empty groups', () => {
    const groups = groupIssues(
      list,
      state({ grouping: { labelGroup: 'g-x' }, showEmptyGroups: { list: true, board: true } }),
      withOutside(),
      NOW,
    );
    expect(keys(groups).some((key) => key.startsWith('label:'))).toBe(false);
    expect(JSON.stringify(groups)).not.toContain('Hidden');
    expect(groups).toEqual(
      groupIssues(
        list,
        state({ grouping: 'status', showEmptyGroups: { list: true, board: true } }),
        withOutside(),
        NOW,
      ),
    );
  });

  it('reads a sub-grouping by such a group as Status, and as None when the grouping is Status', () => {
    expect(grouped('g-a', 'g-y')).toEqual(
      groupIssues(
        list,
        state({ grouping: { labelGroup: 'g-a' }, subGrouping: 'status' }),
        withOutside(),
        NOW,
      ),
    );
    const underStatus = groupIssues(
      list,
      state({ grouping: 'status', subGrouping: { labelGroup: 'G-Y' } }),
      withOutside(),
      NOW,
    );
    expect(underStatus).toEqual(asStatus());
    expect(noSubGroups(underStatus)).toBe(true);
  });

  it('reads both groupings as Status and None when both groups are outside', () => {
    expect(grouped('g-x', 'g-y')).toEqual(asStatus());
    expect(grouped('g-y', 'g-x')).toEqual(asStatus());
  });

  it('brings the grouping back from the same saved state when the team joins the view', () => {
    const saved = state({ grouping: { labelGroup: 'g-x' } });
    const before = JSON.stringify(saved);
    const away = groupIssues(list, saved, withOutside(), NOW);
    const joined = groupIssues(
      [...list, inTeam('i8', 't3', ['x-bug'])],
      saved,
      lookups({
        teamView: false,
        statuses: STATUSES,
        teams: [team('t1', 'ENG'), team('t2', 'DES'), team('t3', 'OPS')],
        labels: [...core, ...outside],
      }),
      NOW,
    );
    expect(JSON.stringify(saved)).toBe(before); // groupIssues never changes the saved state
    expect(keys(away).some((key) => key.startsWith('label:'))).toBe(false);
    // Joined, t3's group combines with the view's groups of its name (g-a, g-b, g-w).
    expect(keys(joined)).toEqual([
      'label:Bug',
      'label:Chore',
      'label:Docs',
      'label:Feature',
      'none',
    ]);
    expect(idsOf(column(joined, 'label:Bug'))).toEqual(['i1', 'i2', 'i3', 'i8']);
  });

  it("still works for the workspace's group, with or without other teams in the lookups", () => {
    expect(keys(grouped('g-w'))).toEqual(keys(groupIssues(list, byType(), several(), NOW)));
    expect(grouped('g-w').some((g) => g.ref.type === 'labelGroup')).toBe(true);
  });

  describe("on a team's own page", () => {
    const own: LookupLabel[] = [
      label('g-a', 'Type', { teamId: 't1', isGroup: true }),
      label('a-bug', 'Bug', { teamId: 't1', parentId: 'g-a' }),
      label('g-w', 'Type', { teamId: null, isGroup: true }),
      label('w-docs', 'Docs', { teamId: null, parentId: 'g-w' }),
      label('g-b', 'Type', { teamId: 't2', isGroup: true }),
      label('b-chore', 'Chore', { teamId: 't2', parentId: 'g-b' }),
    ];
    const page = lookups({
      teamView: true,
      statuses: STATUSES,
      teams: [team('t1', 'ENG')],
      labels: own,
    });
    const pageIssues = [inTeam('p1', 't1', ['a-bug']), inTeam('p2', 't1', ['w-docs'])];
    const onPage = (grouping: string, subGrouping: string | null = null) =>
      groupIssues(
        pageIssues,
        state({
          grouping: { labelGroup: grouping },
          ...(subGrouping === null ? {} : { subGrouping: { labelGroup: subGrouping } }),
        }),
        page,
        NOW,
      );
    const status = groupIssues(pageIssues, state({ grouping: 'status' }), page, NOW);

    it("uses Status for another team's group of the same name, in either case", () => {
      expect(onPage('g-b')).toEqual(status);
      expect(onPage('G-B')).toEqual(status);
    });

    it('gives the result of a deleted group, and lists nothing of the other team', () => {
      const without = lookups({
        teamView: true,
        statuses: STATUSES,
        teams: [team('t1', 'ENG')],
        labels: own.filter((l) => l.id !== 'g-b' && l.parentId !== 'g-b'),
      });
      const deleted = groupIssues(
        pageIssues,
        state({ grouping: { labelGroup: 'g-b' }, showEmptyGroups: { list: true, board: true } }),
        without,
        NOW,
      );
      const outsideGroup = groupIssues(
        pageIssues,
        state({ grouping: { labelGroup: 'g-b' }, showEmptyGroups: { list: true, board: true } }),
        page,
        NOW,
      );
      expect(outsideGroup).toEqual(deleted);
      expect(JSON.stringify(outsideGroup)).not.toContain('Chore');
    });

    it("reads a sub-grouping by the other team's group as Status, and None under Status", () => {
      expect(onPage('g-a', 'g-b')).toEqual(
        groupIssues(
          pageIssues,
          state({ grouping: { labelGroup: 'g-a' }, subGrouping: 'status' }),
          page,
          NOW,
        ),
      );
      const underStatus = groupIssues(
        pageIssues,
        state({ grouping: 'status', subGrouping: { labelGroup: 'G-B' } }),
        page,
        NOW,
      );
      expect(underStatus).toEqual(status);
      expect(noSubGroups(underStatus)).toBe(true);
      expect(onPage('g-b', 'g-b')).toEqual(status);
    });

    it("still groups by the workspace's group and by the team's own", () => {
      expect(keys(onPage('g-w'))).toEqual(['label:Bug', 'label:Docs']);
      expect(keys(onPage('g-a'))).toEqual(['label:Bug', 'label:Docs']);
    });
  });
});
