// PLAN-022 S19 (AC-36, E38, E39): what moving a selection to another board cell sends.
// Written, not run (M2 test pause).
import type { DropIssue, DropLookups } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import {
  movedMessage,
  planSelectionMove,
  type SelectionMoveItem,
} from '../src/features/views/selection-move.js';

const lookups: DropLookups = {
  teamView: true,
  statuses: [],
  labels: [],
  users: [],
  memberships: [],
  teams: [{ id: 't1', key: 'ENG', name: 'Engineering' }],
  privateTeamIds: new Set(),
};
const state = { grouping: 'priority', subGrouping: 'none' } as const;
const issue = (n: number): DropIssue => ({
  teamId: 't1',
  statusId: 's1',
  assigneeId: null,
  priority: 0,
  labelIds: [],
  identifier: `ENG-${n}`,
});
const from = { columnKey: 'value:0', laneKey: null };
const to = { columnKey: 'value:1', laneKey: null };
const items = (count: number): SelectionMoveItem[] =>
  Array.from({ length: count }, (_, at) => ({ id: `i${at + 1}`, issue: issue(at + 1), from }));

describe('planSelectionMove', () => {
  it('gives each issue its own patch and sends nothing for issues already there', () => {
    const plan = planSelectionMove({
      items: [...items(2), { id: 'i3', issue: issue(3), from: to }],
      state,
      to,
      lookups,
    });
    expect(plan).toMatchObject({ kind: 'send', moved: 2, total: 3 });
    if (plan.kind !== 'send') return;
    expect(plan.chunks).toEqual([
      [
        { issue: 'i1', priority: 1 },
        { issue: 'i2', priority: 1 },
      ],
    ]);
  });

  it('leaves out an issue the target refuses and names it (D28)', () => {
    const plan = planSelectionMove({
      items: items(2),
      state: { grouping: 'team', subGrouping: 'none' },
      to,
      lookups,
    });
    expect(plan.kind).toBe('nothing');
    if (plan.kind !== 'nothing') return;
    expect(plan.refused.map((entry) => entry.identifier)).toEqual(['ENG-1', 'ENG-2']);
  });

  it('refuses more than 1,000 issues before anything is sent (E17)', () => {
    expect(planSelectionMove({ items: items(1001), state, to, lookups })).toEqual({
      kind: 'refused',
      message: 'Select at most 1,000 issues to change them together.',
    });
  });

  it.each(['project', 'cycle'] as const)('carries a %s drop, to no value too', (grouping) => {
    const plan = planSelectionMove({
      items: items(1).map((item) => ({
        ...item,
        issue: { ...item.issue, projectId: 'p1', cycleId: 'c1' },
        from: { columnKey: grouping === 'project' ? 'id:p1' : 'id:c1', laneKey: null },
      })),
      state: { grouping, subGrouping: 'none' },
      to: { columnKey: 'none', laneKey: null },
      lookups,
    });
    expect(plan.kind === 'send' && plan.chunks.flat()).toEqual([{ issue: 'i1', [grouping]: null }]);
  });

  describe('block placement in the manual order', () => {
    it('chains the patches between the anchors in one chunk', () => {
      const plan = planSelectionMove({
        items: items(3),
        state,
        to,
        lookups,
        anchors: { up: 'u', down: 'd' },
      });
      if (plan.kind !== 'send') throw new Error('expected a send');
      expect(plan.chunks).toEqual([
        [
          { issue: 'i1', priority: 1, position: { after: 'u', before: 'd' } },
          { issue: 'i2', priority: 1, position: { after: 'i1', before: 'd' } },
          { issue: 'i3', priority: 1, position: { after: 'i2', before: 'd' } },
        ],
      ]);
    });

    it('names no issue of an earlier chunk, with a `down` anchor', () => {
      const plan = planSelectionMove({
        items: items(600),
        state,
        to,
        lookups,
        anchors: { up: 'u', down: 'd' },
      });
      if (plan.kind !== 'send') throw new Error('expected a send');
      expect(plan.chunks.map((part) => part.length)).toEqual([250, 250, 100]);
      expect(plan.chunks[1]?.[0]?.position).toEqual({ before: 'd' });
      expect(plan.chunks[2]?.[0]?.position).toEqual({ before: 'd' });
    });

    it('sends the chunks in reverse order with only an `up` anchor', () => {
      const plan = planSelectionMove({
        items: items(600),
        state,
        to,
        lookups,
        anchors: { up: 'u', down: null },
      });
      if (plan.kind !== 'send') throw new Error('expected a send');
      expect(plan.chunks.map((part) => part.length)).toEqual([100, 250, 250]);
      for (const part of plan.chunks) expect(part[0]?.position).toEqual({ after: 'u' });
    });

    it('keeps the first issue in place in an empty column and anchors the rest to it', () => {
      const plan = planSelectionMove({
        items: [...items(2).map((entry) => ({ ...entry, from: to }))],
        state,
        to,
        lookups,
        anchors: { up: null, down: null },
      });
      if (plan.kind !== 'send') throw new Error('expected a send');
      // Same group, so the first issue has no change at all and is left out.
      expect(plan.chunks).toEqual([[{ issue: 'i2', position: { after: 'i1' } }]]);
    });

    it('moves within the group by position alone', () => {
      const plan = planSelectionMove({
        items: items(2).map((entry) => ({ ...entry, from: to })),
        state,
        to,
        lookups,
        anchors: { up: 'u', down: null },
      });
      if (plan.kind !== 'send') throw new Error('expected a send');
      expect(plan.chunks[0]).toEqual([
        { issue: 'i1', position: { after: 'u' } },
        { issue: 'i2', position: { after: 'i1' } },
      ]);
    });
  });
});

describe('movedMessage', () => {
  it('says everything moved', () => {
    expect(movedMessage(12, 12, [])).toBe('Moved 12 issues.');
    expect(movedMessage(1, 1, [])).toBe('Moved 1 issue.');
  });

  it('names what was left out, each reason once (D28)', () => {
    const reason = 'DES has no Started status.';
    expect(
      movedMessage(10, 12, [
        { identifier: 'DES-1', message: reason },
        { identifier: 'DES-2', message: reason },
      ]),
    ).toBe(`Moved 10 of 12 issues. 2 weren't moved: ${reason}`);
    expect(movedMessage(11, 12, [{ identifier: 'DES-1', message: reason }])).toBe(
      `Moved 11 of 12 issues. 1 wasn't moved: ${reason}`,
    );
  });
});
