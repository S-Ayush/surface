/**
 * PLAN-020 S4 (SPEC-020 §3.6, AC-8; E8, E9, E10, E11, E23, E28, E29): one test per row of the drop
 * table and per refusal text. (Not run yet: tests are paused until the end of M2.)
 */
import { describe, expect, it } from 'vitest';
import { dropPatch, dropPatchInSwimlane, type DropIssue, type DropLookups } from './drop-patch.js';
import type { LookupLabel, LookupStatus } from './issue-groups.js';
import type { StatusCategory } from './status-category.js';

const status = (
  id: string,
  teamId: string,
  name: string,
  category: StatusCategory,
  position: string,
): LookupStatus => ({ id, teamId, name, category, position });
const label = (
  id: string,
  name: string,
  teamId: string | null,
  over: Partial<LookupLabel> = {},
): LookupLabel => ({
  id,
  name,
  teamId,
  parentId: null,
  isGroup: false,
  exclusive: false,
  archivedAt: null,
  ...over,
});

const TYPE = '01900000-0000-7000-8000-000000000001';
const ADA = '01900000-0000-7000-8000-0000000000a1';
const TODO = '01900000-0000-7000-8000-0000000000b1';
const DOING = '01900000-0000-7000-8000-0000000000b2';
const REVIEW = '01900000-0000-7000-8000-0000000000b3';

const lookups: DropLookups = {
  teamView: false,
  statuses: [
    status(TODO, 'des', 'Todo', 'unstarted', 'a0'),
    status(REVIEW, 'des', 'QA', 'started', 'a2'),
    status(DOING, 'des', 'Doing', 'started', 'a1'),
  ],
  labels: [
    label('bug', 'Bug', null),
    label('front', 'Frontend', null),
    label('back', 'Backend', null),
    label('eng-only', 'Infra', 'eng'),
    label('old', 'Old', null, { archivedAt: '2026-01-01T00:00:00.000Z' }),
    label('api-eng', 'API', 'eng'),
    label('api-ops', 'API', 'ops'),
    label(TYPE, 'Type', null, { isGroup: true, exclusive: true }),
    label('type-bug', 'Defect', null, { parentId: TYPE }),
    label('type-feat', 'Feature', null, { parentId: TYPE }),
    label('web', 'Web', null),
  ],
  users: [{ id: ADA, displayName: 'Ada', active: true }],
  memberships: [],
  teams: [
    { id: 'des', key: 'DES', name: 'Design' },
    { id: 'eng', key: 'ENG', name: 'Engineering' },
    { id: 'ops', key: 'OPS', name: 'Operations' },
  ],
  privateTeamIds: new Set(),
};

const issue = (labelIds: readonly string[] = []): DropIssue => ({
  identifier: 'DES-12',
  teamId: 'des',
  statusId: TODO,
  assigneeId: null,
  priority: 0,
  labelIds,
});

const ok = (input: object) => ({ ok: true, input });
const no = (message: string) => ({ ok: false, message });

describe('dropPatch', () => {
  it('a drop to the source group changes nothing', () => {
    expect(dropPatch(issue(), 'team', 'id:x', 'id:x', lookups)).toEqual(ok({}));
  });

  it('a team view status is that status', () => {
    expect(dropPatch(issue(), 'status', `id:${TODO}`, `id:${DOING}`, lookups)).toEqual(
      ok({ status: DOING }),
    );
  });

  it("a named status is the issue's own team's status of that name, or refused (E8)", () => {
    expect(dropPatch(issue(), 'status', 'none', 'status:started:QA', lookups)).toEqual(
      ok({ status: REVIEW }),
    );
    expect(dropPatch(issue(), 'status', 'none', 'status:started:In Review', lookups)).toEqual(
      no('DES has no status named In Review.'),
    );
  });

  it('says which category the team’s status of that name is in', () => {
    expect(dropPatch(issue(), 'status', 'none', 'status:completed:QA', lookups)).toEqual(
      no('In DES, QA is under Started, not Completed. Set its status with S instead.'),
    );
  });

  it('a status type is the first status of that category by position, or refused', () => {
    expect(dropPatch(issue(), 'statusType', 'value:unstarted', 'value:started', lookups)).toEqual(
      ok({ status: DOING }),
    );
    expect(dropPatch(issue(), 'statusType', 'value:unstarted', 'value:completed', lookups)).toEqual(
      no('DES has no Completed status.'),
    );
  });

  it('an assignee column assigns, and No assignee unassigns', () => {
    expect(dropPatch(issue(), 'assignee', 'none', `id:${ADA}`, lookups)).toEqual(
      ok({ assignee: ADA }),
    );
    expect(dropPatch(issue(), 'assignee', `id:${ADA}`, 'none', lookups)).toEqual(
      ok({ assignee: null }),
    );
  });

  it('a non-member of a private team is refused (E9)', () => {
    const closed = { ...lookups, privateTeamIds: new Set(['des']) };
    expect(dropPatch(issue(), 'assignee', 'none', `id:${ADA}`, closed)).toEqual(
      no("Ada isn't a member of DES, so they can't be assigned DES issues."),
    );
  });

  it('priority columns set the priority, No priority included', () => {
    expect(dropPatch(issue(), 'priority', 'none', 'value:2', lookups)).toEqual(ok({ priority: 2 }));
    expect(dropPatch(issue(), 'priority', 'value:2', 'none', lookups)).toEqual(ok({ priority: 0 }));
  });

  it('a label drop adds the target and removes the source only (E10)', () => {
    expect(
      dropPatch(issue(['bug', 'front']), 'label', 'label:Bug', 'label:Backend', lookups),
    ).toEqual(ok({ addLabels: ['back'], removeLabels: ['bug'] }));
  });

  it('No label removes every label (E28)', () => {
    expect(dropPatch(issue(['bug', 'front']), 'label', 'label:Bug', 'none', lookups)).toEqual(
      ok({ removeLabels: ['bug', 'front'] }),
    );
  });

  it("another team's label is refused, naming the team", () => {
    expect(dropPatch(issue(), 'label', 'none', 'label:Infra', lookups)).toEqual(
      no("Infra is an ENG label, so it can't go on DES-12."),
    );
  });

  it('a name only several other teams have is refused as missing', () => {
    expect(dropPatch(issue(), 'label', 'none', 'label:API', lookups)).toEqual(
      no('DES has no label named API.'),
    );
  });

  it('an archived label is refused', () => {
    expect(dropPatch(issue(), 'label', 'none', 'label:Old', lookups)).toEqual(
      no('Old is archived. Unarchive it in settings to add it.'),
    );
  });

  it('from No group to a label of an exclusive group is an add (E11)', () => {
    expect(dropPatch(issue(), { labelGroup: TYPE }, 'none', 'label:Feature', lookups)).toEqual(
      ok({ addLabels: ['type-feat'] }),
    );
  });

  it("No <group> removes that group's labels only (E29)", () => {
    expect(
      dropPatch(issue(['type-bug', 'web']), { labelGroup: TYPE }, 'label:Defect', 'none', lookups),
    ).toEqual(ok({ removeLabels: ['type-bug'] }));
  });

  it('Team is always refused, and None changes nothing', () => {
    expect(dropPatch(issue(), 'team', 'id:a', 'id:b', lookups)).toEqual(
      no('Moving issues between teams arrives with M3.'),
    );
    expect(dropPatch(issue(), 'none', 'none', 'anything', lookups)).toEqual(ok({}));
  });
});

describe('dropPatchInSwimlane', () => {
  const column = { grouping: 'status', fromKey: `id:${TODO}`, toKey: `id:${DOING}` } as const;

  it('puts both changes in one input', () => {
    const lane = { grouping: 'priority', fromKey: 'none', toKey: 'value:1' } as const;
    expect(dropPatchInSwimlane(issue(), column, lane, lookups)).toEqual(
      ok({ status: DOING, priority: 1 }),
    );
  });

  it("refuses the whole drop with the lane's reason (E23)", () => {
    const closed = { ...lookups, privateTeamIds: new Set(['des']) };
    const lane = { grouping: 'assignee', fromKey: 'none', toKey: `id:${ADA}` } as const;
    expect(dropPatchInSwimlane(issue(), column, lane, closed)).toEqual(
      no("Ada isn't a member of DES, so they can't be assigned DES issues."),
    );
  });

  it('an exact status wins over the first status of a type', () => {
    const exact = { grouping: 'status', fromKey: `id:${TODO}`, toKey: `id:${REVIEW}` } as const;
    const type = {
      grouping: 'statusType',
      fromKey: 'value:unstarted',
      toKey: 'value:started',
    } as const;
    expect(dropPatchInSwimlane(issue(), type, exact, lookups)).toEqual(ok({ status: REVIEW }));
    expect(dropPatchInSwimlane(issue(), exact, type, lookups)).toEqual(ok({ status: REVIEW }));
  });
});
