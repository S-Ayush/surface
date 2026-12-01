// SPEC-020 §3.3, §4.1, AC-23 (user decision 2026-12-01): a Label group grouping on a view of several
// teams combines the label groups of exactly the same name; a team's own page uses the saved one.
import { describe, expect, it } from 'vitest';
import { NOW, issue, label, lookups, state, team } from '../test/support/display-fixtures.js';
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

// "Type" in three scopes: ENG (single choice), DES (multiple choice) and the workspace (single).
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
    teams: [team('t1', 'ENG'), team('t2', 'DES')],
    labels: [...labels],
  });

const byType = (over = {}) => state({ grouping: { labelGroup: 'g-a' }, ...over });

// An issue only carries labels of its own team or the workspace (INV-06).
const list = [
  issue('i1', { teamId: 't1', labelIds: ['a-bug', 'w-bug'] }),
  issue('i2', { teamId: 't1', labelIds: ['a-bug', 'a-feat'] }),
  issue('i3', { teamId: 't2', labelIds: ['b-bug', 'b-chore'] }),
  issue('i4', { teamId: 't2', labelIds: ['b-chore', 'w-docs'] }),
  issue('i5'),
  issue('i6', { labelIds: ['not-a-label'] }),
  issue('i7', { teamId: 't1', labelIds: ['a-feat'] }),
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
      [issue('1', { teamId: 't2', labelIds: ['x-bug'] }), issue('2', { labelIds: ['a-bug'] })],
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
      [issue('1', { teamId: 't2', labelIds: ['b-lower'] }), issue('2', { labelIds: ['a-bug'] })],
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
        [issue('1', { teamId: 't1', labelIds: ['a-bug', 'a-feat'] })],
        byType(),
        several(core.filter((l) => l.id === 'g-a' || l.parentId === 'g-a')),
        NOW,
      ),
    );
    const after = keys(
      groupIssues(
        [issue('1', { teamId: 't1', labelIds: ['a-bug', 'a-feat'] })],
        byType(),
        several(),
        NOW,
      ),
    );
    expect(after).toEqual(before);
  });
});

describe('groupIssues: combined label groups only use what the person can see', () => {
  const hidden: LookupLabel[] = [
    label('g-h', 'Type', { teamId: 't3', isGroup: true }),
    label('h-bug', 'Bug', { teamId: 't3', parentId: 'g-h' }),
    label('h-secret', 'Secret', { teamId: 't3', parentId: 'g-h' }),
  ];
  // An issue of a team outside the view is left out, so its labels never show.
  const withHidden = [...list, issue('ih', { teamId: 't3', labelIds: ['h-secret', 'h-bug'] })];

  it('gives the result of a replica that never had a group of a team outside the view', () => {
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
    const moved = core.map((l) =>
      l.id === 'g-a' || l.parentId === 'g-a' ? { ...l, teamId: null } : l,
    );
    const groups = groupIssues(list, byType(), several(moved), NOW);
    expect(keys(groups)).toEqual([
      'label:Bug',
      'label:Chore',
      'label:Docs',
      'label:Feature',
      'none',
    ]);
    expect(column(groups, 'label:Bug')?.ref.type).toBe('labelGroup');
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
      [issue('1', { labelIds: ['a-old'] })],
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
      expect(sub(a, b).every((g) => g.subGroups === undefined)).toBe(true);
    }
  });

  it('compares group ids without case', () => {
    expect(sub('G-A', 'g-B').every((g) => g.subGroups === undefined)).toBe(true);
    expect(sub('g-a', 'G-B')).toEqual(sub('g-a', 'g-b'));
  });

  it('gives the same answer in both directions for a group outside the view with the same name', () => {
    // g-h is a saved group of a team outside the view: it combines with the view's groups of its
    // name (clarification), and the sub-grouping is None whichever way round they are saved.
    const outside = [...core, label('g-h', 'Type', { teamId: 't3', isGroup: true })];
    const forward = sub('g-a', 'g-h', several(outside));
    const backward = sub('g-h', 'g-a', several(outside));
    expect(forward.every((g) => g.subGroups === undefined)).toBe(true);
    expect(backward.every((g) => g.subGroups === undefined)).toBe(true);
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
    expect(groups.some((g) => g.subGroups !== undefined)).toBe(true);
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
      [
        issue('1', { teamId: 't1', labelIds: ['p-1'] }),
        issue('2', { teamId: 't2', labelIds: ['q-1'] }),
      ],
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
      teams: teamIds.map((id) => team(id, id.toUpperCase())),
      labels,
    });
    const many = Array.from({ length: 10_000 }, (_, i) => {
      const teamId = teamIds[i % 20] ?? 't0';
      return issue(`i${String(i).padStart(5, '0')}`, {
        teamId,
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
  // "Type", which is in the lookups but is no team of this page and must never be used.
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
    lookups({ teamView: true, teams: [team('t1', 'ENG')], labels: [...labels] });
  const group = (saved: string, labels: readonly LookupLabel[] = own, issues = pageIssues) =>
    groupIssues(issues, state({ grouping: { labelGroup: saved } }), page(labels), NOW);
  const pageIssues = [
    issue('i1', { labelIds: ['a-bug', 'w-bug'] }), // the same name in both groups: one column
    issue('i2', { labelIds: ['a-bug', 'a-feat'] }), // two of the exclusive group: one column
    issue('i3', { labelIds: ['w-bug', 'w-docs'] }), // two of the multiple-choice group: both
    issue('i4', { labelIds: ['a-feat', 'w-docs'] }), // one label of each group: both columns
    issue('i5'),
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
    expect(group('g-w')).toEqual(group('g-a'));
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
    expect(keys(group('g-w', workspaceOnly))).toEqual([
      'label:Bug',
      'label:Docs',
      'label:Feature',
      'none',
    ]);
  });

  it('keeps a key when the workspace gains or loses a group of the same name', () => {
    const teamOnly = own.filter((l) => l.id === 'g-a' || l.parentId === 'g-a');
    const one = [issue('1', { labelIds: ['a-bug'] })];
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

  it("combines a private team's page the same way", () => {
    const privateTeam = lookups({
      teamView: true,
      teams: [team('p1', 'SEC')],
      labels: [
        label('g-p', 'Type', { teamId: 'p1', isGroup: true }),
        label('p-bug', 'Bug', { teamId: 'p1', parentId: 'g-p' }),
        label('g-w', 'Type', { teamId: null, isGroup: true }),
        label('w-bug', 'Bug', { teamId: null, parentId: 'g-w' }),
        label('w-docs', 'Docs', { teamId: null, parentId: 'g-w' }),
        label('g-b', 'Type', { teamId: 't2', isGroup: true }),
        label('b-secret', 'Chore', { teamId: 't2', parentId: 'g-b' }),
      ],
    });
    const groups = groupIssues(
      [issue('1', { teamId: 'p1', labelIds: ['p-bug', 'w-docs'] })],
      state({ grouping: { labelGroup: 'g-p' } }),
      privateTeam,
      NOW,
    );
    expect(keys(groups)).toEqual(['label:Bug', 'label:Docs', 'none']);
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
      expect(groups.every((g) => g.subGroups === undefined)).toBe(true);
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
    expect(groups.some((g) => g.subGroups !== undefined)).toBe(true);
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
