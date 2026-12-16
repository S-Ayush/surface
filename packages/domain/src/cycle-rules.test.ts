// SPEC-032 §4.1, §4.3, §4.4: states, refs, auto-add, reopen and date edits.
import { describe, expect, it } from 'vitest';
import {
  CYCLE_STATES,
  autoAddCycle,
  canCycleTransition,
  cycleAcceptsIssues,
  cycleAfterReopen,
  cycleDatesProblem,
  cycleDisplayName,
  cyclePromotesStatus,
  inheritsParentCycle,
  resolveCycleRef,
  rollsOver,
  type CycleFacts,
  type CycleState,
} from './cycle-rules.js';
import { STATUS_CATEGORIES } from './status-category.js';

const cycle = (number: number, state: CycleState): CycleFacts => ({
  id: `c${String(number)}`,
  number,
  state,
  startsAt: number * 100,
  endsAt: number * 100 + 100,
});

describe('cycle states', () => {
  it('move forward only', () => {
    const allowed = CYCLE_STATES.flatMap((from) =>
      CYCLE_STATES.filter((to) => canCycleTransition(from, to)).map((to) => `${from}>${to}`),
    );
    expect(allowed).toEqual([
      'upcoming>active',
      'active>closing',
      'active>completed',
      'closing>completed',
    ]);
  });

  it('take issues only while upcoming or active', () => {
    expect(CYCLE_STATES.filter(cycleAcceptsIssues)).toEqual(['upcoming', 'active']);
  });

  it('roll Unstarted and Started issues only', () => {
    expect(STATUS_CATEGORIES.filter(rollsOver)).toEqual(['unstarted', 'started']);
  });

  it('promote only a Backlog issue, and hand a parent’s cycle only to open planned work', () => {
    expect(STATUS_CATEGORIES.filter(cyclePromotesStatus)).toEqual(['backlog']);
    expect(STATUS_CATEGORIES.filter(inheritsParentCycle)).toEqual(['unstarted', 'started']);
  });

  it('name a cycle by its name or its number', () => {
    expect(cycleDisplayName({ number: 12, name: null })).toBe('Cycle 12');
    expect(cycleDisplayName({ number: 12, name: 'Launch' })).toBe('Launch');
  });
});

describe('resolveCycleRef', () => {
  const cycles = [
    cycle(3, 'upcoming'),
    cycle(1, 'completed'),
    cycle(4, 'upcoming'),
    cycle(2, 'active'),
  ];

  it.each([
    ['current', 'c2'],
    ['next', 'c3'],
    ['previous', 'c1'],
    ['c4', 'c4'],
    [4, 'c4'],
    [9, undefined],
    ['unknown', undefined],
  ])('%s is %s', (ref, id) => {
    expect(resolveCycleRef(ref, cycles)?.id).toBe(id);
  });
});

describe('autoAddCycle', () => {
  const active = [cycle(1, 'completed'), cycle(2, 'active'), cycle(3, 'upcoming')];
  const cooldown = [cycle(1, 'completed'), cycle(2, 'completed'), cycle(3, 'upcoming')];
  const closing = [cycle(2, 'closing'), cycle(3, 'upcoming')];

  it.each([
    ['started', 'active', active, 'c2'],
    ['completed', 'active', active, 'c2'],
    ['started', 'cooldown', cooldown, 'c3'],
    ['completed', 'cooldown', cooldown, 'c2'],
    ['started', 'closing', closing, 'c3'],
    ['completed', 'closing', closing, 'c2'],
    ['unstarted', 'active', active, undefined],
    ['canceled', 'cooldown', cooldown, undefined],
    ['started', 'no cycles', [], undefined],
    ['started', 'only upcoming', [cycle(1, 'upcoming')], undefined],
  ] as const)('%s during %s gives %s', (category, _when, cycles, id) => {
    expect(autoAddCycle(category, cycles)?.id).toBe(id);
  });
});

describe('cycleAfterReopen', () => {
  it('moves an issue out of a completed cycle into the active one, or out of any', () => {
    expect(cycleAfterReopen(cycle(1, 'completed'), [cycle(2, 'active')])).toEqual({
      cycleId: 'c2',
    });
    expect(cycleAfterReopen(cycle(1, 'completed'), [cycle(2, 'upcoming')])).toEqual({
      cycleId: null,
    });
  });

  it('leaves every other issue alone', () => {
    expect(cycleAfterReopen(cycle(2, 'active'), [])).toBeUndefined();
    expect(cycleAfterReopen(undefined, [])).toBeUndefined();
  });
});

describe('cycleDatesProblem', () => {
  const others = [cycle(1, 'active'), cycle(2, 'upcoming'), cycle(3, 'upcoming')];
  const edited = cycle(2, 'upcoming');

  it.each([
    [200, 300, undefined],
    [220, 280, undefined],
    [199, 300, 'overlap'],
    [200, 301, 'overlap'],
    [250, 250, 'order'],
  ])('%i to %i is %s', (startsAt, endsAt, problem) => {
    expect(cycleDatesProblem(edited, startsAt, endsAt, others)).toBe(problem);
  });

  it('refuses a cycle that has started', () => {
    expect(cycleDatesProblem(cycle(1, 'active'), 0, 1, others)).toBe('notUpcoming');
  });
});
