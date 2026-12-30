// PLAN-021 S15 (SPEC-021 §3.11; E24, E25): the builder's draft, its limits and what Apply gives
// the bar.
import { FILTER_LIMITS, chipsFromFilter, filterFromChips, type Filter } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import {
  DEPTH_HINT,
  NODES_HINT,
  addBlocked,
  addRow,
  chipsFromDraft,
  draftFromChips,
  firstEmptyRow,
  removeRow,
  switchLogic,
  type DraftGroup,
} from '../src/features/filters/builder-model.js';

const high: Filter = { field: 'priority', op: 'eq', value: 2 };
const urgent: Filter = { field: 'title', op: 'contains', value: 'urgent' };

describe('the builder draft', () => {
  it('opens empty without chips and applies as no filter', () => {
    const draft = draftFromChips([]);
    expect(draft).toEqual({ kind: 'group', logic: 'and', rows: [] });
    expect(chipsFromDraft(draft)).toEqual([]);
  });

  it('opens on the bar and applies back to the same filter', () => {
    const chips = chipsFromFilter({ and: [high, urgent] });
    expect(filterFromChips(chipsFromDraft(draftFromChips(chips)))).toEqual(filterFromChips(chips));
  });

  it('Any of turns the bar into one filter', () => {
    const draft = switchLogic(draftFromChips(chipsFromFilter({ and: [high, urgent] })), []);
    // One Advanced filter chip, written in the canonical form: a root `and` (§3.11 item 5, §4.6).
    expect(chipsFromDraft(draft)).toEqual([{ kind: 'advanced', filter: { or: [high, urgent] } }]);
    expect(filterFromChips(chipsFromDraft(draft))).toEqual({ and: [{ or: [high, urgent] }] });
  });

  it('drops empty groups and unwraps a group of one row', () => {
    let draft = draftFromChips(chipsFromFilter(high));
    draft = addRow(draft, [], 'group');
    expect(filterFromChips(chipsFromDraft(draft))).toEqual(filterFromChips(chipsFromFilter(high)));
  });

  it('finds the first row with no value, inside groups too', () => {
    let draft = addRow(draftFromChips(chipsFromFilter(high)), [], 'group');
    draft = addRow(draft, [1], 'empty');
    draft = addRow(draft, [], 'empty');
    expect(firstEmptyRow(draft)).toEqual([1, 0]);
    expect(firstEmptyRow(removeRow(draft, [1]))).toEqual([1]);
  });

  it('blocks a group past the depth limit', () => {
    const path = Array.from({ length: FILTER_LIMITS.maxDepth - 1 }, () => 0);
    const root: DraftGroup = { kind: 'group', logic: 'and', rows: [] };
    expect(addBlocked(root, path, 'group')).toBe(DEPTH_HINT);
    expect(addBlocked(root, path, 'empty')).toBeUndefined();
    expect(addBlocked(root, path.slice(1), 'group')).toBeUndefined();
  });

  it('blocks any row at the node limit', () => {
    const root: DraftGroup = {
      kind: 'group',
      logic: 'and',
      rows: Array.from({ length: FILTER_LIMITS.maxNodes - 1 }, () => ({ kind: 'empty' as const })),
    };
    expect(addBlocked(root, [], 'empty')).toBe(NODES_HINT);
    expect(addBlocked(root, [], 'group')).toBe(NODES_HINT);
  });
});
