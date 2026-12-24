// PLAN-020 S1, SPEC-020 AC-1 (reading and the strict schema), AC-28 (sizes) and E22: `readViewState`
// repairs field by field and never throws; `ViewStateSchema` refuses what it would repair.
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_VIEW_STATE,
  HIDDEN_COLUMNS_MAX_KEYS,
  VIEW_STATE_MAX_BYTES,
  readViewState,
  VIEW_PROPERTIES,
  ViewStateSchema,
  type ViewState,
} from './view-state.js';
import { utf8Length } from './sha1.js';
import { idKey, labelNameKey, namedStatusKey, NONE_KEY, valueKey } from './view-state-keys.js';

const GROUP = '3f1c3a52-6a41-4d6e-9a53-1f6d7c2b9e10';
const UUID = '0b0e6c7a-1d9c-4f43-8a52-6a0c1d2e3f40';

const valid = (changes: Partial<ViewState> = {}): ViewState => ({
  ...DEFAULT_VIEW_STATE,
  properties: [...DEFAULT_VIEW_STATE.properties],
  ...changes,
});

/** A valid state whose JSON is exactly `target` bytes, padded with hidden column keys. */
function fitTo(target: number): ViewState {
  const keys = ['k'];
  const size = () => utf8Length(JSON.stringify(valid({ hiddenColumns: { label: keys } })));
  let rest = target - size();
  while (rest > 103) {
    keys.push('n'.repeat(Math.min(100, rest - 3 - 4)));
    rest = target - size();
  }
  keys.push('n'.repeat(rest - 3));
  return valid({ hiddenColumns: { label: keys } });
}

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

  it('leaves Project, Cycle and Milestone off until a person turns them on (SPEC-020 §3.8)', () => {
    for (const property of ['project', 'cycle', 'milestone'] as const) {
      expect(VIEW_PROPERTIES).toContain(property);
      expect(DEFAULT_VIEW_STATE.properties).not.toContain(property);
    }
    const chosen = readViewState({ properties: ['id', 'project', 'cycle', 'milestone'] });
    expect(chosen.properties).toEqual(['id', 'project', 'cycle', 'milestone']);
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
      grouping: 'parent',
      subGrouping: 'sprint',
      properties: ['id', 'sprint', 'status', 7],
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

  it('reads hiddenColumns of the wrong type, with an unknown grouping or a key over 100 characters as {} (AC-1)', () => {
    for (const hiddenColumns of [
      { parent: [NONE_KEY] },
      { status: [`id:${'x'.repeat(200)}`] },
      { status: ['x'.repeat(101)] },
      { none: [NONE_KEY] },
      { status: 'none' },
      { status: [1] },
      [],
      'none',
      7,
    ]) {
      expect(readViewState({ layout: 'board', hiddenColumns }).hiddenColumns).toEqual({});
    }
  });

  it('keeps keys that name nothing: the scope check answers them like unknown names (SPEC-021 §4.4)', () => {
    const hiddenColumns = { status: ['nope', 'x:y', '', 'None'], label: ['bogus'] };
    expect(readViewState({ hiddenColumns }).hiddenColumns).toEqual(hiddenColumns);
    expect(ViewStateSchema.safeParse(valid({ hiddenColumns })).success).toBe(true);
  });

  it('keeps a key repeated in a list, and counts repeats towards the 64 keys', () => {
    const hiddenColumns = { status: [NONE_KEY, NONE_KEY] };
    expect(readViewState({ hiddenColumns }).hiddenColumns).toEqual(hiddenColumns);
    expect(ViewStateSchema.safeParse(valid({ hiddenColumns })).success).toBe(true);
    const sixtyFive = { status: Array.from({ length: 65 }, () => NONE_KEY) };
    expect(ViewStateSchema.safeParse(valid({ hiddenColumns: sixtyFive })).success).toBe(false);
    expect(readViewState({ hiddenColumns: sixtyFive }).hiddenColumns).toEqual({});
  });

  it('refuses a key with NUL or an unpaired surrogate, which Postgres cannot store', () => {
    for (const key of ['label:a\u0000b', 'label:\uD800', '\u0000']) {
      expect(ViewStateSchema.safeParse(valid({ hiddenColumns: { label: [key] } })).success).toBe(
        false,
      );
      expect(readViewState({ hiddenColumns: { label: [key] } }).hiddenColumns).toEqual({});
    }
  });

  it('reads a __proto__ key in hiddenColumns as invalid, never as dropped', () => {
    const parsed: unknown = JSON.parse('{"__proto__":["none"],"status":["none"]}');
    expect(
      ViewStateSchema.safeParse(valid({ hiddenColumns: parsed as ViewState['hiddenColumns'] }))
        .success,
    ).toBe(false);
    expect(readViewState({ hiddenColumns: parsed }).hiddenColumns).toEqual({});
  });

  it('reads a __proto__ key anywhere else as an unknown field, and the strict schema refuses it', () => {
    for (const text of [
      '{"__proto__":{"x":1},"layout":"board"}',
      '{"ordering":{"__proto__":1,"field":"title","reversed":true}}',
      '{"showEmptyGroups":{"__proto__":1,"list":true,"board":true}}',
      '{"grouping":{"__proto__":1,"labelGroup":"0b0e6c7a-1d9c-4f43-8a52-6a0c1d2e3f40"}}',
    ]) {
      const parsed: unknown = JSON.parse(text);
      expect(() => readViewState(parsed)).not.toThrow();
      expect(
        ViewStateSchema.safeParse({ ...DEFAULT_VIEW_STATE, ...(parsed as object) }).success,
      ).toBe(false);
      expect(ViewStateSchema.safeParse(readViewState(parsed)).success).toBe(true);
    }
    expect(readViewState(JSON.parse('{"__proto__":{"x":1},"layout":"board"}')).layout).toBe(
      'board',
    );
    expect(
      readViewState(JSON.parse('{"ordering":{"__proto__":1,"field":"title","reversed":true}}'))
        .ordering,
    ).toEqual(DEFAULT_VIEW_STATE.ordering);
  });

  it('does not share hiddenColumns arrays with its input', () => {
    const input = { status: [NONE_KEY] };
    const read = readViewState({ hiddenColumns: input });
    read.hiddenColumns['status']?.push('x');
    expect(input.status).toEqual([NONE_KEY]);
  });

  it('reads {version: 2, layout: board} as version 1 with the board layout', () => {
    const read = readViewState({ version: 2, layout: 'board' });
    expect(read.version).toBe(1);
    expect(read.layout).toBe('board');
  });

  it('reads hiddenColumns under 4 KB in a state over 4 KB as {}', () => {
    // 40 keys of 100 characters: about 4,000 bytes alone, but over 4,096 with the other fields.
    const hiddenColumns = {
      label: Array.from(
        { length: 39 },
        (_, i) => `x${String(i).padStart(2, '0')}${'n'.repeat(96)}`,
      ),
    };
    const alone = utf8Length(JSON.stringify(hiddenColumns));
    expect(alone).toBeLessThan(4096);
    expect(utf8Length(JSON.stringify({ ...DEFAULT_VIEW_STATE, hiddenColumns }))).toBeGreaterThan(
      4096,
    );
    expect(readViewState({ hiddenColumns }).hiddenColumns).toEqual({});
  });

  it('reads properties: unknown names are dropped first, a known repeat is invalid (E22, AC-1)', () => {
    expect(readViewState({ properties: ['sprint'] }).properties).toEqual([]);
    expect(readViewState({ properties: ['sprint', 'id'] }).properties).toEqual(['id']);
    expect(readViewState({ properties: ['id', 'status', 'id'] }).properties).toEqual(
      DEFAULT_VIEW_STATE.properties,
    );
    expect(readViewState({ properties: 'id' }).properties).toEqual(DEFAULT_VIEW_STATE.properties);
  });

  it('accepts exactly 4,096 bytes and refuses 4,097 (AC-28)', () => {
    const exact = fitTo(VIEW_STATE_MAX_BYTES);
    expect(utf8Length(JSON.stringify(exact))).toBe(4096);
    expect(ViewStateSchema.safeParse(exact).success).toBe(true);
    expect(readViewState(exact)).toEqual(exact);
    const over = fitTo(VIEW_STATE_MAX_BYTES + 1);
    expect(utf8Length(JSON.stringify(over))).toBe(4097);
    expect(ViewStateSchema.safeParse(over).success).toBe(false);
    expect(readViewState(over).hiddenColumns).toEqual({});
  });

  it('measures bytes, not characters: under 4,096 characters but over 4,096 bytes fails', () => {
    // Each é is 2 bytes in UTF-8 and 1 UTF-16 unit.
    const keys = Array.from(
      { length: 20 },
      (_, i) => `label:${String(i).padStart(2, '0')}${'é'.repeat(90)}`,
    );
    const state = valid({ hiddenColumns: { label: keys } });
    const text = JSON.stringify(state);
    expect(text.length).toBeLessThan(4096);
    expect(utf8Length(text)).toBeGreaterThan(4096);
    expect(ViewStateSchema.safeParse(state).success).toBe(false);
    expect(readViewState(state).hiddenColumns).toEqual({});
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
      { ...valid(), grouping: 'parent' },
      { ...valid(), grouping: { labelGroup: 'not-a-uuid' } },
      { ...valid(), subGrouping: 'status' },
      { ...valid(), subGrouping: { labelGroup: GROUP }, grouping: { labelGroup: GROUP } },
      { ...valid(), ordering: { field: 'link', reversed: false } },
      { ...valid(), completedIssues: 'pastYear' },
      { ...valid(), showEmptyGroups: { list: true } },
      { ...valid(), properties: ['id', 'id'] },
      { ...valid(), properties: ['sprint'] },
      { ...valid(), hiddenColumns: { parent: [NONE_KEY] } },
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
