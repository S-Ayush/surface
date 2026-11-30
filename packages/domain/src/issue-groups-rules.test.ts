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

describe('groupIssues: the label a group shows', () => {
  const l = lookups({
    labels: [
      label('l-9', 'Bug'),
      label('l-1', 'Bug', { teamId: null, archivedAt: '2026-01-01T00:00:00Z' }),
      label('l-5', 'Bug', { teamId: 't2' }),
    ],
  });
  const chip = (groups: readonly DisplayGroup<DisplayIssue>[]) => {
    const ref = groups.find((g) => g.key === 'label:Bug')?.ref;
    return ref?.type === 'label' ? ref.label?.id : undefined;
  };

  it('is the lowest id of every label the group merges, archived ones too, whatever the issues have', () => {
    for (const labelIds of [['l-9'], ['l-5'], ['l-9', 'l-5']]) {
      const groups = groupIssues([issue('1', { labelIds })], state({ grouping: 'label' }), l, NOW);
      expect(chip(groups)).toBe('l-1');
    }
  });

  it('does not change when Show empty groups is switched', () => {
    const on = state({ grouping: 'label', showEmptyGroups: { list: true, board: true } });
    expect(chip(groupIssues([issue('1', { labelIds: ['l-9'] })], on, l, NOW))).toBe('l-1');
    expect(chip(groupIssues([], on, l, NOW))).toBe('l-1');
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
