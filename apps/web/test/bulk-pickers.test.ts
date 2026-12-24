// PLAN-022 S15, SPEC-022 §3.2: what a picker offers and sends for a selection. Written, not run.
import { describe, expect, it } from 'vitest';
import type { ComposerWorld } from '../src/features/issues/composer-model.js';
import {
  bulkAssignToMe,
  bulkLabelChoice,
  bulkPickerSpec,
  bulkSingleChoice,
  checkedOption,
  DIFFERENT_SCALES,
  NO_COMMON_STATUS,
} from '../src/features/issues/bulk-pickers.js';
import type { IssueFacts } from '../src/features/issues/issue-pickers.js';

const OFF = { scale: 'off' } as never;
const POINTS = { scale: 'fibonacci' } as never;

const world = (over: Partial<ComposerWorld> = {}): ComposerWorld => ({
  me: 'u-me',
  teams: [
    { id: 't1', key: 'ENG', name: 'Eng', private: false, defaultStatusId: 's1', estimate: POINTS },
    { id: 't2', key: 'OPS', name: 'Ops', private: false, defaultStatusId: 's4', estimate: POINTS },
  ],
  memberTeamIds: ['t1', 't2'],
  members: {},
  statuses: [
    { id: 's1', teamId: 't1', name: 'Todo', category: 'unstarted', position: 'a', color: 'gray' },
    { id: 's2', teamId: 't1', name: 'Done', category: 'completed', position: 'b', color: 'green' },
    { id: 's4', teamId: 't2', name: 'Todo', category: 'unstarted', position: 'a', color: 'gray' },
    {
      id: 's5',
      teamId: 't2',
      name: 'Shipped',
      category: 'completed',
      position: 'b',
      color: 'green',
    },
  ],
  labels: [
    { id: 'l1', teamId: null, name: 'Bug', archived: false, isGroup: false, parentId: null },
    { id: 'l2', teamId: 't1', name: 'Eng only', archived: false, isGroup: false, parentId: null },
  ] as never,
  users: [{ id: 'u-me', name: 'Me', displayName: 'Me', email: 'me@x', active: true }] as never,
  homeTeamId: null,
  ...over,
});

const issue = (id: string, teamId: string, over: Partial<IssueFacts> = {}): IssueFacts => ({
  id,
  teamId,
  number: 1,
  title: 't',
  statusId: teamId === 't1' ? 's1' : 's4',
  priority: 0,
  assigneeId: null,
  labelIds: [],
  estimate: null,
  dueDate: null,
  lifecycle: 'live',
  ...over,
});

describe('bulkPickerSpec', () => {
  it('offers one team its own statuses and shows no check for a mixed value', () => {
    const spec = bulkPickerSpec('status', world(), [
      issue('a', 't1'),
      issue('b', 't1', { statusId: 's2' }),
    ]);
    expect(spec.kind).toBe('status');
    if (spec.kind === 'status') {
      expect(spec.options.map((o) => o.label)).toEqual(['Todo', 'Done']);
      expect(spec.mixed).toBe(true);
      expect(checkedOption(spec)).toBeNull();
    }
  });

  it('offers several teams only the statuses whose name and category exist in all, by name', () => {
    const spec = bulkPickerSpec('status', world(), [issue('a', 't1'), issue('b', 't2')]);
    expect(spec.kind === 'status' && spec.options.map((o) => o.id)).toEqual(['Todo']);
  });

  it('says so when the teams share no status', () => {
    const w = world({
      statuses: world()
        .statuses.filter((s) => s.id !== 's4' && s.id !== 's5')
        .concat([
          {
            id: 's9',
            teamId: 't2',
            name: 'Open',
            category: 'started',
            position: 'a',
            color: 'gray',
          },
        ]),
    });
    const spec = bulkPickerSpec('status', w, [issue('a', 't1'), issue('b', 't2')]);
    expect(spec).toEqual({ kind: 'unavailable', message: NO_COMMON_STATUS });
  });

  it('refuses an estimate for teams with different scales', () => {
    const w = world();
    const teams = [w.teams[0], { ...w.teams[1], estimate: OFF }] as never;
    const spec = bulkPickerSpec('estimate', { ...w, teams }, [issue('a', 't1'), issue('b', 't2')]);
    expect(spec).toEqual({ kind: 'unavailable', message: DIFFERENT_SCALES });
  });

  it('offers workspace labels only for several teams, and team labels for one, with tri-state', () => {
    const many = bulkPickerSpec('labels', world(), [issue('a', 't1'), issue('b', 't2')]);
    expect(many.kind === 'labels' && many.options.map((o) => o.id)).toEqual(['l1']);
    const one = bulkPickerSpec('labels', world(), [
      issue('a', 't1', { labelIds: ['l1'] }),
      issue('b', 't1'),
    ]);
    expect(one.kind === 'labels' && one.options.map((o) => o.id)).toEqual(['l2', 'l1']);
    expect(one.kind === 'labels' && one.states['l1']).toBe('some');
    expect(one.kind === 'labels' && one.states['l2']).toBe('none');
  });
});

describe('what a choice sends', () => {
  it('writes nothing for an issue the choice leaves as it is', () => {
    const facts = [issue('a', 't1', { priority: 2 }), issue('b', 't1', { priority: 1 })];
    expect(bulkSingleChoice('priority', facts, '2')).toEqual([{ issue: 'b', priority: 2 }]);
  });

  it('sends a status by name across teams', () => {
    const patches = bulkSingleChoice('status', [issue('a', 't1'), issue('b', 't2')], 'Todo', {
      byName: true,
    });
    expect(patches.map((p) => p.status)).toEqual(['Todo', 'Todo']);
  });

  it('applies label toggles to every issue, skipping what is already so', () => {
    const facts = [issue('a', 't1', { labelIds: ['l1'] }), issue('b', 't1')];
    expect(bulkLabelChoice(facts, [], ['l1'])).toEqual([{ issue: 'b', addLabels: ['l1'] }]);
    expect(bulkLabelChoice(facts, ['l1'], [])).toEqual([{ issue: 'a', removeLabels: ['l1'] }]);
  });

  it('leaves an issue already assigned to me unchanged when assigning to me', () => {
    const facts = [issue('a', 't1', { assigneeId: 'u-me' }), issue('b', 't1')];
    expect(bulkAssignToMe(world(), facts)).toEqual([{ issue: 'b', assignee: 'u-me' }]);
  });
});
