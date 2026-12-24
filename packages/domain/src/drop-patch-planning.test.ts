// SPEC-020 §3.6, §3.10 (M3): a drop on a Project or Cycle column sets that field.
import { describe, expect, it } from 'vitest';
import { dropPatch, dropPatchInSwimlane, type DropIssue, type DropLookups } from './drop-patch.js';

const PROJECT = '01900000-0000-7000-8000-0000000000c1';
const NOW_CYCLE = '01900000-0000-7000-8000-0000000000d1';
const OLD_CYCLE = '01900000-0000-7000-8000-0000000000d2';
const OTHER_CYCLE = '01900000-0000-7000-8000-0000000000d3';

const lookups: DropLookups = {
  teamView: false,
  statuses: [],
  labels: [],
  users: [],
  memberships: [],
  teams: [
    { id: 'des', key: 'DES', name: 'Design' },
    { id: 'eng', key: 'ENG', name: 'Engineering' },
  ],
  projects: [{ id: PROJECT, name: 'Website', teamId: 'des' }],
  cycles: [
    { id: NOW_CYCLE, teamId: 'des', name: 'Cycle 3', number: 3, state: 'active' },
    { id: OLD_CYCLE, teamId: 'des', name: 'Cycle 1', number: 1, state: 'completed' },
    { id: OTHER_CYCLE, teamId: 'eng', name: 'Cycle 2', number: 2, state: 'active' },
  ],
  privateTeamIds: new Set(),
};

const issue: DropIssue = {
  identifier: 'DES-12',
  teamId: 'des',
  statusId: 's',
  assigneeId: null,
  priority: 0,
  labelIds: [],
};

describe('dropPatch: Project', () => {
  it('sets the project of the column', () => {
    expect(dropPatch(issue, 'project', 'none', `id:${PROJECT}`, lookups)).toEqual({
      ok: true,
      input: { project: PROJECT },
    });
  });

  it('clears the project on a drop into No project', () => {
    expect(dropPatch(issue, 'project', `id:${PROJECT}`, 'none', lookups)).toEqual({
      ok: true,
      input: { project: null },
    });
  });

  it('refuses a project that is gone', () => {
    const result = dropPatch(
      issue,
      'project',
      'none',
      'id:01900000-0000-7000-8000-0000000000ff',
      lookups,
    );
    expect(result).toEqual({
      ok: false,
      message: "That group isn't available any more. Reload and try again.",
    });
  });
});

describe('dropPatch: Cycle', () => {
  it('sets the cycle of the column', () => {
    expect(dropPatch(issue, 'cycle', 'none', `id:${NOW_CYCLE}`, lookups)).toEqual({
      ok: true,
      input: { cycle: NOW_CYCLE },
    });
  });

  it('clears the cycle on a drop into No cycle', () => {
    expect(dropPatch(issue, 'cycle', `id:${NOW_CYCLE}`, 'none', lookups)).toEqual({
      ok: true,
      input: { cycle: null },
    });
  });

  it("refuses another team's cycle and says why", () => {
    const result = dropPatch(issue, 'cycle', 'none', `id:${OTHER_CYCLE}`, lookups);
    expect(result).toEqual({
      ok: false,
      message: "Cycle 2 belongs to another team, so DES-12 can't join it.",
    });
  });

  it('refuses a cycle that has ended', () => {
    const result = dropPatch(issue, 'cycle', 'none', `id:${OLD_CYCLE}`, lookups);
    expect(result).toEqual({
      ok: false,
      message: 'Cycle 1 has ended and takes no new issues. Pick a current or upcoming cycle.',
    });
  });
});

describe('dropPatchInSwimlane with Project columns and Cycle lanes', () => {
  it('sends both changes in one input', () => {
    const result = dropPatchInSwimlane(
      issue,
      { grouping: 'project', fromKey: 'none', toKey: `id:${PROJECT}` },
      { grouping: 'cycle', fromKey: 'none', toKey: `id:${NOW_CYCLE}` },
      lookups,
    );
    expect(result).toEqual({ ok: true, input: { project: PROJECT, cycle: NOW_CYCLE } });
  });
});

describe('dropPatch: Parent issue', () => {
  it('refuses the drop and points to Set parent…', () => {
    expect(
      dropPatch(issue, 'parent', 'none', 'id:01900000-0000-7000-8000-0000000000e1', lookups),
    ).toEqual({
      ok: false,
      message: 'To change a parent, use "Set parent…" in the command menu or on the issue page.',
    });
  });
});
