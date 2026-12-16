// PLAN-021 S20 (AC-28): the order a drop produces. NOT RUN (M2 test pause).
import { describe, expect, it } from 'vitest';
import { teamOrderAfterDrop } from '../src/features/teams/team-order.js';

const ids = ['a', 'b', 'c'];

describe('teamOrderAfterDrop', () => {
  it('moves a team below the one it is dropped under', () => {
    expect(teamOrderAfterDrop(ids, 'a', 'c', true)).toEqual(['b', 'c', 'a']);
  });
  it('moves a team above the one it is dropped over', () => {
    expect(teamOrderAfterDrop(ids, 'c', 'a', false)).toEqual(['c', 'a', 'b']);
  });
  it('changes nothing when the team stays where it is', () => {
    expect(teamOrderAfterDrop(ids, 'a', 'b', false)).toBeNull();
    expect(teamOrderAfterDrop(ids, 'a', 'a', true)).toBeNull();
  });
  it('ignores a team that is no longer shown', () => {
    expect(teamOrderAfterDrop(ids, 'x', 'a', false)).toBeNull();
  });
});
