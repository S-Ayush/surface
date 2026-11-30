// PLAN-020 S1, SPEC-020 AC-1 (reading and the strict schema), AC-28 (sizes) and E22: `readViewState`
// repairs field by field and never throws; `ViewStateSchema` refuses what it would repair.
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_VIEW_STATE,
  HIDDEN_COLUMNS_MAX_KEYS,
  readViewState,
  VIEW_PROPERTIES,
  ViewStateSchema,
  type ViewState,
} from './view-state.js';
import { idKey, labelNameKey, namedStatusKey, NONE_KEY, valueKey } from './view-state-keys.js';

const GROUP = '3f1c3a52-6a41-4d6e-9a53-1f6d7c2b9e10';
const UUID = '0b0e6c7a-1d9c-4f43-8a52-6a0c1d2e3f40';

const valid = (changes: Partial<ViewState> = {}): ViewState => ({
  ...DEFAULT_VIEW_STATE,
  properties: [...DEFAULT_VIEW_STATE.properties],
  ...changes,
});

describe('DEFAULT_VIEW_STATE (AC-1)', () => {
  it('is the M1 list: status groups, priority order, every completed issue, the M1 columns', () => {
    expect(DEFAULT_VIEW_STATE).toEqual({
      version: 1,
      layout: 'list',
      grouping: 'status',
      subGrouping: 'none',
      ordering: { field: 'priority', reversed: false },
      completedIssues: 'all',
      showEmptyGroups: { list: false, board: false },
      showSubIssues: true,
      groupCount: 'issues',
      properties: [
        'priority',
        'id',
        'status',
        'labels',
        'estimate',
        'dueDate',
        'assignee',
        'createdAt',
      ],
      hiddenColumns: {},
    });
    expect(ViewStateSchema.safeParse(DEFAULT_VIEW_STATE).success).toBe(true);
  });

  it('is never changed by a caller that edits what it read', () => {
    const read = readViewState({});
    read.properties.push('updatedAt');
    read.hiddenColumns['status'] = [NONE_KEY];
    read.ordering.reversed = true;
    expect(readViewState({})).toEqual(DEFAULT_VIEW_STATE);
    expect(DEFAULT_VIEW_STATE.properties).not.toContain('updatedAt');
  });
});

describe('readViewState (AC-1, E22)', () => {
  it('reads anything that is not an object as the default', () => {
    for (const json of [null, undefined, 7, 'list', [], true]) {
      expect(readViewState(json)).toEqual(DEFAULT_VIEW_STATE);
    }
  });

  it('keeps every valid field', () => {
    const state = valid({
      layout: 'board',
      grouping: { labelGroup: GROUP },
      subGrouping: 'assignee',
      ordering: { field: 'dueDate', reversed: true },
      completedIssues: 'pastWeek',
      showEmptyGroups: { list: false, board: true },
      showSubIssues: false,
      groupCount: 'estimate',
      properties: ['id', 'priority'],
      hiddenColumns: {
        status: [idKey(UUID), NONE_KEY],
        [`labelGroup:${GROUP}`]: [labelNameKey('Bug')],
      },
    });
    expect(readViewState(state)).toEqual(state);
  });

  it('repairs each invalid or missing field on its own', () => {
    const read = readViewState({
      layout: 'board',
      grouping: 'sprint',
      subGrouping: 'assignee',
      ordering: { field: 'title', reversed: 'yes' },
      completedIssues: 'pastWeek',
      showEmptyGroups: { list: true },
      groupCount: 3,
    });
    expect(read.layout).toBe('board');
    expect(read.grouping).toBe('status');
    expect(read.subGrouping).toBe('assignee');
    expect(read.ordering).toEqual(DEFAULT_VIEW_STATE.ordering);
    expect(read.completedIssues).toBe('pastWeek');
    expect(read.showEmptyGroups).toEqual({ list: false, board: false });
    expect(read.showSubIssues).toBe(true);
    expect(read.groupCount).toBe('issues');
    expect(ViewStateSchema.safeParse(read).success).toBe(true);
  });

  it('drops unknown fields', () => {
    const read = readViewState({ layout: 'board', zoom: 3 });
    expect(Object.keys(read).sort()).toEqual(Object.keys(DEFAULT_VIEW_STATE).sort());
  });

  it("degrades a newer client's unknown grouping and unknown property (E22)", () => {
    const read = readViewState({
      grouping: 'project',
      subGrouping: 'cycle',
      properties: ['id', 'project', 'status', 7, 'id'],
    });
    expect(read.grouping).toBe('status');
    expect(read.subGrouping).toBe('none');
    expect(read.properties).toEqual(['id', 'status']);
  });

  it('reads a sub-grouping equal to the grouping as none', () => {
    expect(readViewState({ grouping: 'assignee', subGrouping: 'assignee' }).subGrouping).toBe(
      'none',
    );
    const read = readViewState({
      grouping: { labelGroup: GROUP },
      subGrouping: { labelGroup: GROUP.toUpperCase() },
    });
    expect(read.subGrouping).toBe('none');
    // The default grouping is Status, so a bare sub-grouping of Status reads as none too.
    expect(readViewState({ subGrouping: 'status' }).subGrouping).toBe('none');
  });

  it('keeps the order of the properties array: rows use §3.8 order', () => {
    expect(readViewState({ properties: ['updatedAt', 'id'] }).properties).toEqual([
      'updatedAt',
      'id',
    ]);
    expect(readViewState({ properties: [] }).properties).toEqual([]);
  });

  it('reads an over-size hiddenColumns as {} and keeps the other fields (plan choice)', () => {
    const keys = Array.from({ length: HIDDEN_COLUMNS_MAX_KEYS + 1 }, (_, i) => valueKey(i));
    const read = readViewState({ layout: 'board', hiddenColumns: { priority: keys } });
    expect(read.hiddenColumns).toEqual({});
    expect(read.layout).toBe('board');
  });

  it('reads hiddenColumns with an unknown grouping, a bad key or a repeat as {}', () => {
    for (const hiddenColumns of [
      { project: [NONE_KEY] },
      { status: ['nope'] },
      { status: [NONE_KEY, NONE_KEY] },
      { status: [`id:${'x'.repeat(200)}`] },
      { none: [NONE_KEY] },
    ]) {
      expect(readViewState({ hiddenColumns }).hiddenColumns).toEqual({});
    }
  });

  it('reads a state over 4 KB as one with no hidden columns', () => {
    const hiddenColumns = {
      label: Array.from({ length: 60 }, (_, i) =>
        labelNameKey(`${String(i).padStart(2, '0')}${'n'.repeat(92)}`),
      ),
    };
    expect(JSON.stringify(hiddenColumns).length).toBeGreaterThan(4096);
    expect(readViewState({ hiddenColumns }).hiddenColumns).toEqual({});
  });
});

describe('ViewStateSchema (AC-1, AC-28)', () => {
  it('accepts a valid state and refuses what readViewState would repair', () => {
    expect(ViewStateSchema.safeParse(valid()).success).toBe(true);
    const refused: unknown[] = [
      { ...valid(), version: 2 },
      { ...valid(), layout: 'timeline' },
      { ...valid(), grouping: 'project' },
      { ...valid(), grouping: { labelGroup: 'not-a-uuid' } },
      { ...valid(), subGrouping: 'status' },
      { ...valid(), subGrouping: { labelGroup: GROUP }, grouping: { labelGroup: GROUP } },
      { ...valid(), ordering: { field: 'link', reversed: false } },
      { ...valid(), completedIssues: 'pastYear' },
      { ...valid(), showEmptyGroups: { list: true } },
      { ...valid(), properties: ['id', 'id'] },
      { ...valid(), properties: ['project'] },
      { ...valid(), hiddenColumns: { status: ['bogus'] } },
      { ...valid(), extra: true },
    ];
    for (const value of refused) {
      expect(ViewStateSchema.safeParse(value).success).toBe(false);
    }
  });

  it('allows a sub-grouping that differs from the grouping, and none', () => {
    expect(ViewStateSchema.safeParse(valid({ subGrouping: 'assignee' })).success).toBe(true);
    expect(
      ViewStateSchema.safeParse(valid({ grouping: 'none', subGrouping: 'none' })).success,
    ).toBe(true);
  });

  it('accepts exactly 64 hidden keys and refuses 65 (AC-28)', () => {
    const at = (n: number) =>
      valid({ hiddenColumns: { priority: Array.from({ length: n }, (_, i) => valueKey(i)) } });
    expect(ViewStateSchema.safeParse(at(HIDDEN_COLUMNS_MAX_KEYS)).success).toBe(true);
    expect(ViewStateSchema.safeParse(at(HIDDEN_COLUMNS_MAX_KEYS + 1)).success).toBe(false);
  });

  it('counts the keys of all groupings together', () => {
    const half = Array.from({ length: 33 }, (_, i) => valueKey(i));
    const state = valid({ hiddenColumns: { priority: half, statusType: half } });
    expect(ViewStateSchema.safeParse(state).success).toBe(false);
  });

  it('accepts the longest legal key (67 characters) and refuses one over 100', () => {
    const longest = namedStatusKey('completed', 'n'.repeat(50));
    expect(longest).toHaveLength(67);
    expect(ViewStateSchema.safeParse(valid({ hiddenColumns: { status: [longest] } })).success).toBe(
      true,
    );
    const tooLong = labelNameKey('n'.repeat(95));
    expect(tooLong.length).toBeGreaterThan(100);
    expect(ViewStateSchema.safeParse(valid({ hiddenColumns: { label: [tooLong] } })).success).toBe(
      false,
    );
    expect(
      ViewStateSchema.safeParse(valid({ hiddenColumns: { label: [labelNameKey('n'.repeat(94))] } }))
        .success,
    ).toBe(true);
  });

  it('refuses a state over 4 KB as JSON', () => {
    // 64 keys of 100 characters is about 6.6 KB: the 4 KB limit bites before the key count.
    const keys = Array.from({ length: 64 }, (_, i) =>
      labelNameKey(`${String(i).padStart(2, '0')}${'n'.repeat(92)}`),
    );
    const state = valid({ hiddenColumns: { label: keys } });
    expect(JSON.stringify(state).length).toBeGreaterThan(4096);
    expect(ViewStateSchema.safeParse(state).success).toBe(false);
  });

  it('lists every property once in VIEW_PROPERTIES', () => {
    expect(new Set(VIEW_PROPERTIES).size).toBe(VIEW_PROPERTIES.length);
  });
});
