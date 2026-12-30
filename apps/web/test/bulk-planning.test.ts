// SPEC-022 §3.2 with SPEC-030, SPEC-032 and SPEC-033: project, cycle and milestone for a
// selection: what is offered across teams, what is shown as mixed, what is sent, and that it undoes.
import { issueBulkUpdate, type InverseRead } from '@surface/operations';
import { describe, expect, it } from 'vitest';
import {
  bulkPickerSpec,
  bulkProjectMilestone,
  bulkSingleChoice,
} from '../src/features/issues/bulk-pickers.js';
import type { ComposerWorld } from '../src/features/issues/composer-model.js';
import {
  pickerSpec,
  type IssueFacts,
  type PlanningChoices,
} from '../src/features/issues/issue-pickers.js';
import { NONE } from '../src/features/issues/picker-options.js';

const team = (id: string, key: string) => ({
  id,
  key,
  name: key,
  private: id === 'sec',
  defaultStatusId: `${id}-todo`,
  estimate: { scale: 'off' as const, extended: false, allowZero: false },
});
const world: ComposerWorld = {
  me: 'u-me',
  homeTeamId: null,
  memberTeamIds: ['eng', 'ops', 'sec'],
  teams: [team('eng', 'ENG'), team('ops', 'OPS'), team('sec', 'SEC')],
  members: {},
  statuses: [],
  labels: [],
  users: [],
};

const planning: PlanningChoices = {
  projects: [
    { id: 'p-web', label: 'Website' },
    { id: 'p-sec', label: 'Hardening', onlyTeamId: 'sec' },
  ],
  cycles: [
    { teamId: 'eng', option: { id: 'e-now', label: 'Cycle 1' }, when: 'current' },
    { teamId: 'eng', option: { id: 'e-next', label: 'Cycle 2' }, when: 'next' },
    { teamId: 'ops', option: { id: 'o-now', label: 'Cycle 7' }, when: 'current' },
  ],
};

const facts = (id: string, teamId: string, extra: Partial<IssueFacts> = {}): IssueFacts => ({
  id,
  teamId,
  number: 1,
  title: id,
  statusId: `${teamId}-todo`,
  priority: 0,
  assigneeId: null,
  labelIds: [],
  estimate: null,
  dueDate: null,
  projectId: null,
  cycleId: null,
  lifecycle: 'live',
  ...extra,
});

const single = (spec: ReturnType<typeof bulkPickerSpec>) => {
  if (spec.kind === 'unavailable' || spec.mode !== 'single') throw new Error('not single');
  return spec;
};
const ids = (spec: ReturnType<typeof bulkPickerSpec>) => single(spec).options.map((o) => o.id);

describe('project for a selection', () => {
  it('offers only projects every issue can join', () => {
    const across = [facts('a', 'eng'), facts('b', 'sec')];
    expect(ids(bulkPickerSpec('project', world, across, planning))).toEqual([NONE, 'p-web']);
    const own = [facts('b', 'sec'), facts('c', 'sec')];
    expect(ids(bulkPickerSpec('project', world, own, planning))).toEqual([NONE, 'p-web', 'p-sec']);
  });

  it('leaves another team’s private project out of one issue’s picker too', () => {
    const spec = pickerSpec('project', world, facts('a', 'eng'), planning);
    expect(spec?.mode === 'single' && spec.options.map((o) => o.id)).toEqual([NONE, 'p-web']);
  });

  it('shows a mixed value and changes only the issues not there yet', () => {
    const chosen = [facts('a', 'eng', { projectId: 'p-web' }), facts('b', 'eng')];
    expect(single(bulkPickerSpec('project', world, chosen, planning))).toMatchObject({
      mixed: true,
      value: null,
    });
    expect(bulkSingleChoice('project', chosen, 'p-web')).toEqual([
      { issue: 'b', project: 'p-web' },
    ]);
    expect(bulkProjectMilestone(chosen, 'p-web', 'm1')).toEqual([
      { issue: 'a', milestone: 'm1' },
      { issue: 'b', project: 'p-web', milestone: 'm1' },
    ]);
  });
});

describe('“No milestone” in the second step', () => {
  it('clears it for the issues already in the chosen project', () => {
    const chosen = [
      facts('a', 'eng', { projectId: 'p-web', milestoneId: 'm0' }),
      facts('b', 'eng', { projectId: 'p-web', milestoneId: null }),
      facts('c', 'eng'),
    ];
    expect(bulkProjectMilestone(chosen, 'p-web', null)).toEqual([
      { issue: 'a', milestone: null },
      // Moving to the project leaves the milestone empty by itself (INV-12).
      { issue: 'c', project: 'p-web' },
    ]);
  });
});

describe('cycle for a selection', () => {
  it('lists the team’s cycles for one team', () => {
    const chosen = [facts('a', 'eng'), facts('b', 'eng')];
    expect(ids(bulkPickerSpec('cycle', world, chosen, planning))).toEqual([
      NONE,
      'e-now',
      'e-next',
    ]);
  });

  it('offers across teams only what every team has, and sends each its own', () => {
    const chosen = [facts('a', 'eng'), facts('b', 'ops')];
    expect(ids(bulkPickerSpec('cycle', world, chosen, planning))).toEqual([NONE, 'current']);
    expect(bulkSingleChoice('cycle', chosen, 'current', { planning })).toEqual([
      { issue: 'a', cycle: 'e-now' },
      { issue: 'b', cycle: 'o-now' },
    ]);
  });

  it('checks "Current cycle" when every issue is in its team’s current one', () => {
    const chosen = [
      facts('a', 'eng', { cycleId: 'e-now' }),
      facts('b', 'ops', { cycleId: 'o-now' }),
    ];
    expect(single(bulkPickerSpec('cycle', world, chosen, planning)).value).toBe('current');
  });
});

describe('undo of a planning change to a selection', () => {
  const A = '01900000-0000-7000-8000-000000000001';
  const B = '01900000-0000-7000-8000-000000000002';
  const id = (n: number) => `01900000-0000-7000-8000-0000000001${String(n).padStart(2, '0')}`;
  const [TEAM, TODO, OLD, NEW, MILE, CYCLE, PARENT] = [1, 2, 3, 4, 5, 6, 7].map(id);
  const row = (issue: string, extra: Record<string, unknown>) => ({
    id: issue,
    teamId: TEAM,
    statusId: TODO,
    priority: 0,
    labelIds: [],
    projectId: null,
    projectMilestoneId: null,
    cycleId: null,
    parentId: null,
    sortOrder: 'a0',
    archivedAt: null,
    deletedAt: null,
    ...extra,
  });
  const rows: Record<string, Record<string, unknown>> = {
    [`Issue ${A}`]: row(A, { projectId: OLD, projectMilestoneId: MILE }),
    [`Issue ${B}`]: row(B, {}),
    [`Issue ${PARENT ?? ''}`]: row(PARENT ?? '', {}),
    [`Team ${TEAM ?? ''}`]: { id: TEAM, key: 'ENG', estimateScale: 'off' },
    [`WorkflowStatus ${TODO ?? ''}`]: { id: TODO, teamId: TEAM, category: 'unstarted' },
    [`Project ${NEW ?? ''}`]: { id: NEW },
    [`Cycle ${CYCLE ?? ''}`]: { id: CYCLE, teamId: TEAM },
  };
  const read: InverseRead = {
    get: (model, ref) => rows[`${model} ${ref}`],
    find: () => [],
    neighbour: () => undefined,
  };
  const undo = (patch: Record<string, string | null>) =>
    issueBulkUpdate
      .inverse?.({ updates: [A, B].map((issue) => ({ issue, ...patch })) }, read)
      ?.map((call) => (call.input as { updates: unknown[] }).updates);

  it('puts back each issue’s project and milestone', () => {
    expect(undo({ project: NEW ?? '' })).toEqual([
      [
        { issue: A, project: OLD, milestone: MILE },
        { issue: B, project: null },
      ],
    ]);
  });

  it('puts back each issue’s cycle and parent', () => {
    for (const [field, value] of [
      ['cycle', CYCLE],
      ['parent', PARENT],
    ] as const) {
      expect(undo({ [field]: value ?? '' })).toEqual([
        [
          { issue: A, [field]: null },
          { issue: B, [field]: null },
        ],
      ]);
    }
  });
});
