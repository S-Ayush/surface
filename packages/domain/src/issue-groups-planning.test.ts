// SPEC-020 §3.10 (M3): grouping by project and by cycle. Plan choices recorded in PLAN-034: group
// order (cycles: current, upcoming soonest first, past latest first; projects by name) and No
// project / No cycle last.
import { describe, expect, it } from 'vitest';
import { NOW, issue, lookups, state } from '../test/support/display-fixtures.js';
import {
  groupIssues,
  type DisplayGroup,
  type DisplayIssue,
  type LookupCycle,
  type LookupParent,
  type LookupProject,
} from './issue-groups.js';

const project = (id: string, name: string, teamId = 't1'): LookupProject => ({ id, name, teamId });
const cycle = (
  id: string,
  number: number,
  stateName: LookupCycle['state'],
  teamId = 't1',
): LookupCycle => ({ id, teamId, number, name: `Cycle ${String(number)}`, state: stateName });

const keys = (groups: readonly DisplayGroup<DisplayIssue>[]): string[] => groups.map((g) => g.key);
const names = (groups: readonly DisplayGroup<DisplayIssue>[]): string[] =>
  groups.map((g) => g.name);

describe('groupIssues: Project', () => {
  const projects = [project('p-web', 'Website'), project('p-api', 'API')];

  it('groups by project, orders the groups by name and puts No project last', () => {
    const groups = groupIssues(
      [
        issue('1', { projectId: 'p-web' }),
        issue('2'),
        issue('3', { projectId: 'p-api' }),
        issue('4', { projectId: null }),
      ],
      state({ grouping: 'project' }),
      lookups({ projects }),
      NOW,
    );
    expect(names(groups)).toEqual(['API', 'Website', 'No project']);
    expect(keys(groups)).toEqual(['id:p-api', 'id:p-web', 'none']);
    expect(groups[2]?.count).toBe(2);
    expect(groups[2]?.ref).toEqual({ type: 'project', project: null });
  });

  it('reads a project the lookups lack (deleted or not visible) as No project', () => {
    const groups = groupIssues(
      [issue('1', { projectId: 'p-gone' }), issue('2', { projectId: 'p-api' })],
      state({ grouping: 'project' }),
      lookups({ projects }),
      NOW,
    );
    expect(names(groups)).toEqual(['API', 'No project']);
  });

  it('reads every issue as No project when the lookups have no projects', () => {
    const groups = groupIssues(
      [issue('1', { projectId: 'p-api' })],
      state({ grouping: 'project' }),
      lookups(),
      NOW,
    );
    expect(names(groups)).toEqual(['No project']);
  });

  it('Show empty groups lists every project of the view and No project', () => {
    const on = state({ grouping: 'project', showEmptyGroups: { list: true, board: true } });
    const groups = groupIssues([], on, lookups({ projects }), NOW);
    expect(names(groups)).toEqual(['API', 'Website', 'No project']);
  });

  it('leaves out the empty groups of a project whose team the view does not cover', () => {
    const on = state({ grouping: 'project', showEmptyGroups: { list: true, board: true } });
    const groups = groupIssues(
      [],
      on,
      lookups({ projects: [...projects, project('p-other', 'Other', 't2')] }),
      NOW,
    );
    expect(names(groups)).not.toContain('Other');
  });
});

describe('groupIssues: Cycle', () => {
  const cycles = [
    cycle('c-past1', 1, 'completed'),
    cycle('c-past2', 2, 'completed'),
    cycle('c-now', 3, 'active'),
    cycle('c-next', 4, 'upcoming'),
    cycle('c-later', 5, 'upcoming'),
  ];

  it('lists the current cycle first, then upcoming soonest first, then past latest first', () => {
    const groups = groupIssues(
      [
        issue('1', { cycleId: 'c-past1' }),
        issue('2', { cycleId: 'c-later' }),
        issue('3', { cycleId: 'c-now' }),
        issue('4', { cycleId: 'c-past2' }),
        issue('5', { cycleId: 'c-next' }),
        issue('6'),
      ],
      state({ grouping: 'cycle' }),
      lookups({ cycles }),
      NOW,
    );
    expect(names(groups)).toEqual([
      'Cycle 3',
      'Cycle 4',
      'Cycle 5',
      'Cycle 2',
      'Cycle 1',
      'No cycle',
    ]);
  });

  it('treats a closing cycle as the current one', () => {
    const groups = groupIssues(
      [issue('1', { cycleId: 'c-up' }), issue('2', { cycleId: 'c-closing' })],
      state({ grouping: 'cycle' }),
      lookups({ cycles: [cycle('c-up', 9, 'upcoming'), cycle('c-closing', 8, 'closing')] }),
      NOW,
    );
    expect(keys(groups)).toEqual(['id:c-closing', 'id:c-up']);
  });

  it('reads a cycle the lookups lack as No cycle', () => {
    const groups = groupIssues(
      [issue('1', { cycleId: 'c-gone' })],
      state({ grouping: 'cycle' }),
      lookups({ cycles }),
      NOW,
    );
    expect(names(groups)).toEqual(['No cycle']);
  });

  it('Show empty groups lists every cycle of the view in the same order', () => {
    const on = state({ grouping: 'cycle', showEmptyGroups: { list: true, board: true } });
    expect(names(groupIssues([], on, lookups({ cycles }), NOW))).toEqual([
      'Cycle 3',
      'Cycle 4',
      'Cycle 5',
      'Cycle 2',
      'Cycle 1',
      'No cycle',
    ]);
  });

  it('works as a sub-grouping: project columns with cycle lanes', () => {
    const groups = groupIssues(
      [issue('1', { projectId: 'p-api', cycleId: 'c-now' }), issue('2', { projectId: 'p-api' })],
      state({ grouping: 'project', subGrouping: 'cycle' }),
      lookups({ projects: [project('p-api', 'API')], cycles }),
      NOW,
    );
    expect(names(groups)).toEqual(['API']);
    expect(names(groups[0]?.subGroups ?? [])).toEqual(['Cycle 3', 'No cycle']);
  });
});

describe('groupIssues: Parent issue (SPEC-030, SPEC-020 §3.10)', () => {
  const parent = (id: string, number: number, title: string, teamId = 't1'): LookupParent => ({
    id,
    teamId,
    number,
    name: `ENG-${String(number)} ${title}`,
  });
  const parents = [parent('i-b', 12, 'Login'), parent('i-a', 7, 'Search')];

  it('groups sub-issues under their parent, by number, with No parent issue last', () => {
    const groups = groupIssues(
      [
        issue('1', { parentId: 'i-b' }),
        issue('2'),
        issue('3', { parentId: 'i-a' }),
        issue('4', { parentId: 'i-b' }),
      ],
      state({ grouping: 'parent' }),
      lookups({ parents }),
      NOW,
    );
    expect(names(groups)).toEqual(['ENG-7 Search', 'ENG-12 Login', 'No parent issue']);
    expect(keys(groups)).toEqual(['id:i-a', 'id:i-b', 'none']);
    expect(groups.map((g) => g.count)).toEqual([1, 2, 1]);
    expect(groups[2]?.ref).toEqual({ type: 'parent', parent: null });
  });

  it('reads a parent the lookups lack (deleted or not visible) as No parent issue', () => {
    const groups = groupIssues(
      [issue('1', { parentId: 'i-gone' }), issue('2', { parentId: 'i-a' })],
      state({ grouping: 'parent' }),
      lookups({ parents }),
      NOW,
    );
    expect(names(groups)).toEqual(['ENG-7 Search', 'No parent issue']);
  });

  it('reads every issue as No parent issue when the lookups have no parents', () => {
    const groups = groupIssues(
      [issue('1', { parentId: 'i-a' })],
      state({ grouping: 'parent' }),
      lookups(),
      NOW,
    );
    expect(names(groups)).toEqual(['No parent issue']);
  });

  it('Show empty groups lists the parents of the view, and not those of a team it does not cover', () => {
    const on = state({ grouping: 'parent', showEmptyGroups: { list: true, board: true } });
    const groups = groupIssues(
      [],
      on,
      lookups({ parents: [...parents, parent('i-x', 3, 'Other team', 't2')] }),
      NOW,
    );
    expect(names(groups)).toEqual(['ENG-7 Search', 'ENG-12 Login', 'No parent issue']);
  });
});
