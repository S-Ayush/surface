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

const list = [
  issue('i1', { labelIds: ['a-bug', 'b-bug', 'w-bug'] }),
  issue('i2', { labelIds: ['a-bug', 'a-feat'] }),
  issue('i3', { labelIds: ['b-bug', 'b-chore'] }),
  issue('i4', { labelIds: ['a-feat', 'b-chore'] }),
  issue('i5'),
  issue('i6', { labelIds: ['not-a-label'] }),
];

describe('groupIssues: label groups of the same name are combined', () => {
  it('gives one column per label name across the groups of every team and the workspace', () => {
    const groups = groupIssues(list, byType(), several(), NOW);
    expect(keys(groups)).toEqual(['label:Bug', 'label:Chore', 'label:Feature', 'none']);
    expect(groups.at(-1)?.name).toBe('No Type');
  });

  it('puts an issue once in a column however many groups give it', () => {
    const groups = groupIssues(list, byType(), several(), NOW);
    expect(idsOf(column(groups, 'label:Bug'))).toEqual(['i1', 'i2', 'i3']);
  });

  it('applies the one-label rule to each group alone, and lists an issue under several groups', () => {
    const groups = groupIssues(list, byType(), several(), NOW);
    // i2 has two labels of ENG's single-choice group: it shows under the first in order (Bug).
    expect(idsOf(column(groups, 'label:Feature'))).toEqual(['i4']);
    // i3 has two labels of DES's multiple-choice group: both columns.
    expect(idsOf(column(groups, 'label:Chore'))).toEqual(['i3', 'i4']);
    // i4 has labels of two different groups: two columns.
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
      [issue('1', { labelIds: ['x-bug'] }), issue('2', { labelIds: ['a-bug'] })],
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
    const labels = [...core, label('b-lower', 'bug', { teamId: 't2', parentId: 'g-b' })];
    const groups = groupIssues(
      [issue('1', { labelIds: ['b-lower'] }), issue('2', { labelIds: ['a-bug'] })],
      byType(),
      several(labels),
      NOW,
    );
    expect(keys(groups)).toEqual(['label:Bug', 'label:bug']);
  });

  it('gives the chosen group first and every combined label to the header and the drop', () => {
    const groups = groupIssues(list, byType(), several(), NOW);
    const ref = column(groups, 'label:Bug')?.ref;
    if (ref?.type !== 'labelGroup') throw new Error('expected a label group column');
    expect(ref.group.id).toBe('g-a');
    expect(ref.groups.map((g) => g.id)).toEqual(['g-a', 'g-b', 'g-w']);
    expect(ref.labels.map((l) => l.id)).toEqual(['a-bug', 'b-bug', 'w-bug']);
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
        [issue('1', { labelIds: ['a-bug', 'a-feat'] })],
        byType(),
        several(core.filter((l) => l.id === 'g-a' || l.parentId === 'g-a')),
        NOW,
      ),
    );
    const after = keys(
      groupIssues([issue('1', { labelIds: ['a-bug', 'a-feat'] })], byType(), several(), NOW),
    );
    expect(after).toEqual(before);
  });

  it("uses id:<uuid> on a team's own page and combines nothing there", () => {
    const page = lookups({ teamView: true, teams: [team('t1', 'ENG')], labels: core });
    const groups = groupIssues(list, byType(), page, NOW);
    expect(keys(groups)).toEqual(['id:a-bug', 'id:a-feat', 'none']);
    expect(idsOf(column(groups, 'id:a-bug'))).toEqual(['i1', 'i2']);
  });
});

describe('groupIssues: combined label groups only use what the person can see', () => {
  const hidden: LookupLabel[] = [
    label('g-h', 'Type', { teamId: 't3', isGroup: true }),
    label('h-bug', 'Bug', { teamId: 't3', parentId: 'g-h' }),
    label('h-secret', 'Secret', { teamId: 't3', parentId: 'g-h' }),
  ];
  const withHidden = [...list, issue('ih', { labelIds: ['h-secret', 'a-bug'] })];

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
    expect(keys(groups)).toEqual(['label:Bug', 'label:Chore', 'label:Feature', 'none']);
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
      'label:Feature',
      'none',
    ]);
    const rows = (todo?.subGroups ?? []).flatMap((g) => g.rows.map((r) => r.key));
    expect(new Set(rows).size).toBe(rows.length);
  });
});
