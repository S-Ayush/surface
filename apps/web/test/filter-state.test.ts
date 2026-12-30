// PLAN-021 S13: the bar's state functions: the one rule for unfinished chips, adding, replacing
// and removing, where focus goes after a removal (first, middle, last and only chip), and the exact
// announcements of §7.4.
import type { Chip } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import {
  addChip,
  announcementFor,
  announcements,
  focusAfterRemove,
  isFinished,
  issueCountText,
  removeChip,
  replaceChip,
  settleChips,
} from '../src/features/filters/filter-state.js';

const priority = (values: number[]): Chip => ({
  kind: 'values',
  field: 'priority',
  negate: false,
  noValue: false,
  values,
});
const unfinished: Chip = {
  kind: 'values',
  field: 'assignee',
  negate: false,
  noValue: false,
  values: [],
};

describe('unfinished chips are never in the bar (open question, one rule)', () => {
  it('a chip with no value and no "No F" is unfinished', () => {
    expect(isFinished(unfinished)).toBe(false);
    expect(isFinished(priority([1]))).toBe(true);
    expect(isFinished({ ...unfinished, noValue: true })).toBe(true);
  });

  it('settleChips drops them, keeping the order of the rest', () => {
    expect(settleChips([priority([1]), unfinished, priority([2])])).toEqual([
      priority([1]),
      priority([2]),
    ]);
  });

  it('adding nothing or an unfinished chip adds nothing', () => {
    const chips = [priority([1])];
    expect(addChip(chips, undefined)).toEqual(chips);
    expect(addChip(chips, unfinished)).toEqual(chips);
  });

  it('replacing a chip with nothing or an unfinished chip removes it', () => {
    const chips = [priority([1]), priority([2])];
    expect(replaceChip(chips, 0, undefined)).toEqual([priority([2])]);
    expect(replaceChip(chips, 1, unfinished)).toEqual([priority([1])]);
  });
});

describe('adding, replacing, removing', () => {
  it('adds at the end, so the same chip twice is allowed (E22)', () => {
    expect(addChip([priority([2])], priority([2]))).toEqual([priority([2]), priority([2])]);
  });
  it('replaces in place and ignores an index that is not there', () => {
    const chips = [priority([1]), priority([2])];
    expect(replaceChip(chips, 1, priority([3]))).toEqual([priority([1]), priority([3])]);
    expect(replaceChip(chips, 5, priority([3]))).toEqual(chips);
  });
  it('removes one chip', () => {
    expect(removeChip([priority([1]), priority([2]), priority([3])], 1)).toEqual([
      priority([1]),
      priority([3]),
    ]);
  });
});

describe('focus after removing a chip', () => {
  it('the first of three: the chip that took its place', () => {
    expect(focusAfterRemove(0, 3)).toEqual({ kind: 'chip', index: 0 });
  });
  it('a middle chip: the chip that took its place', () => {
    expect(focusAfterRemove(1, 3)).toEqual({ kind: 'chip', index: 1 });
  });
  it('the last chip: the new last chip', () => {
    expect(focusAfterRemove(2, 3)).toEqual({ kind: 'chip', index: 1 });
  });
  it('the only chip: the Filter button, never <body>', () => {
    expect(focusAfterRemove(0, 1)).toEqual({ kind: 'button' });
  });
});

describe('announcements (§7.4)', () => {
  it('"Filter added: Assignee is Ada. 12 issues."', () => {
    expect(announcements.added('Assignee is Ada', 12)).toBe(
      'Filter added: Assignee is Ada. 12 issues.',
    );
  });
  it('one issue, no issues, and thousands', () => {
    expect(issueCountText(1)).toBe('1 issue');
    expect(issueCountText(0)).toBe('No issues');
    expect(issueCountText(10000)).toBe('10,000 issues');
  });
  it('removal and change use the same shape; remove all names no chip', () => {
    expect(announcementFor({ kind: 'removed', name: 'Priority is High' }, 40)).toBe(
      'Filter removed: Priority is High. 40 issues.',
    );
    expect(announcementFor({ kind: 'changed', name: 'Priority is not High' }, 3)).toBe(
      'Filter changed: Priority is not High. 3 issues.',
    );
    expect(announcementFor({ kind: 'removedAll' }, 40)).toBe('All filters removed. 40 issues.');
  });
  it('the builder announces its Apply', () => {
    expect(announcementFor({ kind: 'advanced' }, 12)).toBe('Advanced filter applied. 12 issues.');
  });
});
