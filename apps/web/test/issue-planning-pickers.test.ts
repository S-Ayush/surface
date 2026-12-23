// SPEC-034 §7: the project and cycle pickers (`Shift+P`, `Shift+C`). Like the other bound pickers,
// they offer a "No …" choice first and send one `issue.update`; a cycle is offered only to its own team.
import { describe, expect, it } from 'vitest';
import type { ComposerWorld } from '../src/features/issues/composer-model.js';
import {
  pickerSpec,
  singleInput,
  type IssueFacts,
  type PlanningChoices,
} from '../src/features/issues/issue-pickers.js';
import { NONE } from '../src/features/issues/picker-options.js';

const world: ComposerWorld = {
  me: 'u-me',
  homeTeamId: null,
  memberTeamIds: ['eng'],
  teams: [
    {
      id: 'eng',
      key: 'ENG',
      name: 'Engineering',
      private: false,
      defaultStatusId: 'eng-todo',
      estimate: { scale: 'off', extended: false, allowZero: false },
    },
  ],
  members: {},
  statuses: [],
  labels: [],
  users: [],
};

const planning: PlanningChoices = {
  projects: [{ id: 'p-web', label: 'Website', keywords: 'eng active' }],
  cycles: [
    { teamId: 'eng', option: { id: 'c-1', label: 'Cycle 1', keywords: 'active 1' } },
    { teamId: 'ops', option: { id: 'c-9', label: 'Cycle 9', keywords: 'active 9' } },
  ],
};

const facts = (extra: Partial<IssueFacts> = {}): IssueFacts => ({
  id: 'i-1',
  teamId: 'eng',
  number: 1,
  title: 'Fix it',
  statusId: 'eng-todo',
  priority: 0,
  assigneeId: null,
  labelIds: [],
  estimate: null,
  dueDate: null,
  lifecycle: 'live',
  ...extra,
});

describe('the project picker', () => {
  it('offers "No project" first, then the projects, with the issue’s own marked as the value', () => {
    const spec = pickerSpec('project', world, facts({ projectId: 'p-web' }), planning);
    expect(spec?.mode === 'single' && spec.value).toBe('p-web');
    expect(spec?.mode === 'single' && spec.options.map((o) => o.id)).toEqual([NONE, 'p-web']);
  });

  it('sends the project, null for "No project", and nothing for the current value', () => {
    expect(singleInput('project', facts(), 'p-web')).toEqual({ issue: 'i-1', project: 'p-web' });
    expect(singleInput('project', facts({ projectId: 'p-web' }), NONE)).toEqual({
      issue: 'i-1',
      project: null,
    });
    expect(singleInput('project', facts({ projectId: 'p-web' }), 'p-web')).toBeUndefined();
    expect(singleInput('project', facts(), NONE)).toBeUndefined();
  });
});

describe('the cycle picker', () => {
  it('offers only the issue’s own team’s cycles', () => {
    const spec = pickerSpec('cycle', world, facts({ cycleId: 'c-1' }), planning);
    expect(spec?.mode === 'single' && spec.value).toBe('c-1');
    expect(spec?.mode === 'single' && spec.options.map((o) => o.id)).toEqual([NONE, 'c-1']);
  });

  it('sends the cycle, null for "No cycle", and nothing for the current value', () => {
    expect(singleInput('cycle', facts(), 'c-1')).toEqual({ issue: 'i-1', cycle: 'c-1' });
    expect(singleInput('cycle', facts({ cycleId: 'c-1' }), NONE)).toEqual({
      issue: 'i-1',
      cycle: null,
    });
    expect(singleInput('cycle', facts({ cycleId: 'c-1' }), 'c-1')).toBeUndefined();
  });
});
