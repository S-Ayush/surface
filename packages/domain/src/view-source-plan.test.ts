// PLAN-021 S11b (SPEC-021 AC-43). NOT RUN (M2 test pause).
import { describe, expect, it } from 'vitest';
import { planViewSource, type ViewSourceCandidate } from './view-source-plan.js';

const MIB = 1024 * 1024;
const team = (
  teamId: string,
  mib: number | undefined,
  more: Partial<ViewSourceCandidate> = {},
): ViewSourceCandidate => ({
  teamId,
  stored: false,
  fixed: false,
  followed: false,
  bytes: mib === undefined ? undefined : mib * MIB,
  openedRank: null,
  ...more,
});
const base = {
  budgetBytes: 35 * MIB,
  storedBytes: 20 * MIB,
  removableBytes: 0,
  slots: 100,
  held: new Set<string>(),
};

describe('planViewSource', () => {
  it('pins the teams that fit the room and reads the rest from the server', () => {
    const plan = planViewSource({
      ...base,
      candidates: [team('d', 19.6), team('c', 6.53), team('a', 1.96), team('b', 3.27)],
    });
    expect(plan.pinned).toEqual(['a', 'b', 'c']);
    expect(plan.server).toEqual(['d']);
    expect(plan.roomBytes).toBe(15 * MIB);
    expect(plan.leftBytes / MIB).toBeCloseTo(3.24, 2);
  });

  it('charges a stored removable team once', () => {
    const stored = { stored: true };
    const plan = planViewSource({
      ...base,
      storedBytes: 31.76 * MIB,
      removableBytes: 11.76 * MIB,
      candidates: [team('a', 1.96, stored), team('b', 3.27, stored), team('c', 6.53, stored)],
    });
    expect(plan.roomBytes).toBeCloseTo(15 * MIB);
    expect(plan.pinned).toHaveLength(3);
  });

  it('charges nothing for a stored team another tab holds', () => {
    const plan = planViewSource({
      ...base,
      storedBytes: 23.27 * MIB,
      candidates: [team('b', 3.27, { stored: true, fixed: true })],
    });
    expect(plan.roomBytes).toBeCloseTo(11.73 * MIB);
    expect(plan.leftBytes).toBe(plan.roomBytes);
  });

  it('never pins a team of unknown size that is not stored', () => {
    expect(planViewSource({ ...base, candidates: [team('a', undefined)] }).server).toEqual(['a']);
  });

  it('prefers the most recently opened team, then the smallest', () => {
    const plan = planViewSource({
      ...base,
      slots: 2,
      candidates: [team('small', 1), team('big', 2), team('recent', 5, { openedRank: 0 })],
    });
    expect(plan.pinned).toEqual(['recent', 'small']);
    expect(plan.server).toEqual(['big']);
  });

  it('keeps every pin the view already holds', () => {
    const plan = planViewSource({
      ...base,
      held: new Set(['d']),
      candidates: [team('d', 19.6), team('a', 1.96)],
    });
    expect(plan.pinned).toContain('d');
  });
});
