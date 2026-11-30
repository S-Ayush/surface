// PLAN-020 S2 review fixes: English name order (SPEC-020 §3.3, §3.4), one rule for which issues
// show, `teamView` (SPEC-020 §3.3, §4.1.1, E17, AC-32), the chip label of a merged group, and `now`.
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
import { groupIssues, type DisplayGroup, type DisplayIssue } from './issue-groups.js';

const ids = (group: DisplayGroup<DisplayIssue> | undefined): string[] =>
  (group?.issues ?? []).map((i) => i.id);
const keys = (groups: readonly DisplayGroup<DisplayIssue>[]): string[] => groups.map((g) => g.key);

describe('groupIssues: names sort alphabetically in English, and every group has one place', () => {
  const l = lookups({
    users: [
      user('u-frank', 'Frank'),
      user('u-emile', 'Émile'),
      user('u-ed', 'Ed'),
      user('u-zed', 'Zed'),
    ],
  });
  const everyone = [
    issue('1', { assigneeId: 'u-frank' }),
    issue('2', { assigneeId: 'u-emile' }),
    issue('3', { assigneeId: 'u-ed' }),
    issue('4', { assigneeId: 'u-zed' }),
  ];
  const byAssignee = state({ grouping: 'assignee' });

  it('puts "Émile" between "Ed" and "Frank", not after "Zed"', () => {
    const groups = groupIssues(everyone, byAssignee, l, NOW);
    expect(groups.map((g) => g.name)).toEqual(['Ed', 'Émile', 'Frank', 'Zed']);
  });

  it('gives the same groups for every input order', () => {
    const forward = groupIssues(everyone, byAssignee, l, NOW);
    const backward = groupIssues([...everyone].reverse(), byAssignee, l, NOW);
    expect(keys(backward)).toEqual(keys(forward));
  });

  it('keeps names equal after Unicode normalisation as separate groups, in a fixed order', () => {
    const twin = lookups({ users: [user('u1', 'é'), user('u2', 'é')] });
    const list = [issue('1', { assigneeId: 'u1' }), issue('2', { assigneeId: 'u2' })];
    const a = groupIssues(list, byAssignee, twin, NOW);
    const b = groupIssues([...list].reverse(), byAssignee, twin, NOW);
    expect(a).toHaveLength(2);
    expect(keys(b)).toEqual(keys(a));
  });

  it('uses English rules, not the machine language: Swedish would put "ä" after "z"', () => {
    const swedish = lookups({ users: [user('u1', 'ä'), user('u2', 'z'), user('u3', 'b')] });
    const groups = groupIssues(
      [
        issue('1', { assigneeId: 'u1' }),
        issue('2', { assigneeId: 'u2' }),
        issue('3', { assigneeId: 'u3' }),
      ],
      byAssignee,
      swedish,
      NOW,
    );
    expect(groups.map((g) => g.name)).toEqual(['ä', 'b', 'z']);
  });

  it("keeps M1's name order for named status groups, whatever a collator says", () => {
    const l2 = lookups({
      teamView: false,
      teams: [team('t1', 'ENG'), team('t2', 'DES')],
      statuses: [
        status('a', 'Émile', 'started', 'a0', 't1'),
        status('b', 'Zed', 'started', 'a0', 't2'),
      ],
    });
    const groups = groupIssues(
      [issue('1', { statusId: 'a' }), issue('2', { statusId: 'b' })],
      state(),
      l2,
      NOW,
    );
    // Code units, as `namedStatusGroups`: "Zed" before "Émile".
    expect(groups.map((g) => g.name)).toEqual(['Zed', 'Émile']);
  });
});

describe('groupIssues: which issues show does not depend on the grouping', () => {
  it('leaves out an issue whose team the lookups lack, under every grouping', () => {
    const list = [issue('1'), issue('2', { teamId: 'tX' })];
    for (const grouping of ['none', 'status', 'assignee', 'label', 'priority'] as const) {
      const groups = groupIssues(list, state({ grouping }), lookups(), NOW);
      expect(groups.flatMap((g) => ids(g))).toEqual(['1']);
    }
  });

  it('leaves out an issue whose status the lookups lack, even under None', () => {
    const list = [issue('1', { statusId: 'gone' })];
    const groups = groupIssues(list, state({ grouping: 'none' }), lookups(), NOW);
    expect(groups.flatMap((g) => ids(g))).toEqual([]);
  });
});

describe('groupIssues: My issues and team pages (teamView)', () => {
  const one = lookups({ teamView: false });

  it('gives a person in one team the named groups of My issues, keyed by name and category', () => {
    const groups = groupIssues([issue('1', { statusId: 's-review' })], state(), one, NOW);
    expect(keys(groups)).toEqual(['status:started:In Review']);
  });

  it('keeps those keys when a second team joins', () => {
    const two = { ...one, teams: [team('t1', 'ENG'), team('t2', 'DES')] };
    const list = [issue('1', { statusId: 's-review' })];
    expect(keys(groupIssues(list, state(), two, NOW))).toEqual(
      keys(groupIssues(list, state(), one, NOW)),
    );
  });

  it('offers Team grouping on My issues for one team, and reads it as None on a team page', () => {
    const asked = state({ grouping: 'team' });
    expect(groupIssues([issue('1')], asked, one, NOW)[0]?.key).toBe('id:t1');
    expect(groupIssues([issue('1')], asked, lookups(), NOW)[0]?.ref.type).toBe('none');
  });
});

describe('groupIssues: the label a group shows (display only)', () => {
  const chip = (groups: readonly DisplayGroup<DisplayIssue>[], key = 'label:Bug') => {
    const ref = groups.find((g) => g.key === key)?.ref;
    return ref?.type === 'label' ? ref.label?.id : undefined;
  };
  const byLabel = state({ grouping: 'label' });
  const showEmpty = state({ grouping: 'label', showEmptyGroups: { list: true, board: true } });

  it('is the lowest id of the live labels the view can use, whatever the issues have', () => {
    const l = lookups({
      labels: [
        label('l-9', 'Bug'),
        label('l-7', 'Bug', { teamId: null }),
        label('l-1', 'Bug', { teamId: 't2' }), // a team outside the view: never shown
        label('l-2', 'Bug', { teamId: null, archivedAt: '2026-01-01T00:00:00Z' }),
      ],
    });
    for (const labelIds of [['l-9'], ['l-7'], ['l-9', 'l-7'], ['l-1']]) {
      expect(chip(groupIssues([issue('1', { labelIds })], byLabel, l, NOW))).toBe('l-7');
    }
  });

  it('never shows a label group, even one with the same name and the lowest id', () => {
    const l = lookups({
      labels: [label('a-group', 'Bug', { isGroup: true }), label('z-label', 'Bug')],
    });
    expect(chip(groupIssues([issue('1', { labelIds: ['z-label'] })], byLabel, l, NOW))).toBe(
      'z-label',
    );
  });

  it('uses an archived label only when nothing else has the name, and the issue still shows', () => {
    const l = lookups({
      labels: [
        label('l-5', 'Bug', { archivedAt: '2026-01-01T00:00:00Z' }),
        label('l-3', 'Bug', { teamId: null, archivedAt: '2026-01-01T00:00:00Z' }),
      ],
    });
    const groups = groupIssues([issue('1', { labelIds: ['l-5'] })], byLabel, l, NOW);
    expect(chip(groups)).toBe('l-3');
    expect(groups.find((g) => g.key === 'label:Bug')?.issues.map((i) => i.id)).toEqual(['1']);
  });

  it('does not change when Show empty groups is switched', () => {
    const l = lookups({ labels: [label('l-9', 'Bug'), label('l-4', 'Bug', { teamId: null })] });
    expect(chip(groupIssues([issue('1', { labelIds: ['l-9'] })], showEmpty, l, NOW))).toBe('l-4');
    expect(chip(groupIssues([], showEmpty, l, NOW))).toBe('l-4');
    expect(chip(groupIssues([issue('1', { labelIds: ['l-9'] })], byLabel, l, NOW))).toBe('l-4');
  });
});

describe('groupIssues: Team as a sub-grouping (E17)', () => {
  it('reads Team as None on a team page, so there are no sub-groups', () => {
    const groups = groupIssues(
      [issue('1')],
      state({ grouping: 'status', subGrouping: 'team' }),
      lookups(),
      NOW,
    );
    expect(groups[0]?.subGroups).toBeNull();
  });

  it('keeps Team as a sub-grouping where several teams can show', () => {
    const l = lookups({ teamView: false, teams: [team('t1', 'ENG'), team('t2', 'DES')] });
    const groups = groupIssues(
      [issue('1'), issue('2', { teamId: 't2' })],
      state({ grouping: 'status', subGrouping: 'team' }),
      l,
      NOW,
    );
    expect(groups[0]?.subGroups?.map((g) => g.key)).toEqual(['id:t1', 'id:t2']);
  });
});

describe('groupIssues: now', () => {
  it('does not hide closed issues when now is not a finite number', () => {
    const list = [issue('1', { statusId: 's-done', completedAt: '2026-11-29T00:00:00Z' })];
    const groups = groupIssues(
      list,
      state({ completedIssues: 'pastDay', grouping: 'none' }),
      lookups(),
      Number.NaN,
    );
    expect(groups.flatMap((g) => ids(g))).toEqual(['1']);
  });
});
