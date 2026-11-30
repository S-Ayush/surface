/**
 * The view state: the layout and display options of one issue view (SPEC-020 §4.1). SPEC-021
 * stores it in `CustomView.display`, `ViewDefault.display` and `ViewPreference.display`.
 *
 * Two entry points, as for preferences (`readPreferences` in `@surface/operations`):
 * - `ViewStateSchema` is strict and checks what an operation writes, so the server never stores a
 *   malformed value;
 * - `readViewState` never fails: it reads each field on its own and falls back to that field's
 *   default, so a value from a newer client, or a corrupt row, still renders.
 */
import { z } from 'zod';
import { COMPLETED_WINDOWS } from './completed-window.js';
import { utf8Length } from './sha1.js';
import { GROUP_KEY_MAX_LENGTH, parseGroupingKey, parseGroupKey } from './view-state-keys.js';

export const VIEW_LAYOUTS = ['list', 'board'] as const;

/** Groupings that name no id. M3 adds `project`, `cycle` and `parent` (SPEC-020 §3.10). */
export const VIEW_PLAIN_GROUPINGS = [
  'none',
  'status',
  'statusType',
  'assignee',
  'priority',
  'label',
  'team',
] as const;

export const VIEW_ORDERING_FIELDS = [
  'manual',
  'title',
  'status',
  'priority',
  'assignee',
  'createdAt',
  'updatedAt',
  'dueDate',
  'estimate',
] as const;

/** Display properties in the order rows and cards show them (SPEC-020 §3.8). */
export const VIEW_PROPERTIES = [
  'priority',
  'id',
  'status',
  'labels',
  'estimate',
  'dueDate',
  'assignee',
  'createdAt',
  'updatedAt',
] as const;

export const VIEW_GROUP_COUNTS = ['issues', 'estimate'] as const;

/** At most this many group keys in `hiddenColumns` (SPEC-020 §4.1). */
export const HIDDEN_COLUMNS_MAX_KEYS = 64;

/** A view state is at most 4 KB as JSON (SPEC-020 §4.1). */
export const VIEW_STATE_MAX_BYTES = 4096;

const groupingSchema = z.union([
  z.enum(VIEW_PLAIN_GROUPINGS),
  z.strictObject({ labelGroup: z.uuid() }),
]);
const subGroupingSchema = groupingSchema;
export type ViewGrouping = z.infer<typeof groupingSchema>;

const orderingSchema = z.strictObject({
  field: z.enum(VIEW_ORDERING_FIELDS),
  reversed: z.boolean(),
});

const showEmptyGroupsSchema = z.strictObject({ list: z.boolean(), board: z.boolean() });

const propertiesSchema = z
  .array(z.enum(VIEW_PROPERTIES))
  .refine((list) => new Set(list).size === list.length, {
    message: 'Display properties can be listed only once each',
  });

const hiddenColumnsSchema = z
  .record(z.string(), z.array(z.string()))
  .superRefine((columns, ctx) => {
    let total = 0;
    for (const [grouping, keys] of Object.entries(columns)) {
      if (parseGroupingKey(grouping).kind === 'unreadable') {
        ctx.addIssue({ code: 'custom', message: `Unknown grouping "${grouping}"`, abort: true });
        return;
      }
      if (new Set(keys).size !== keys.length) {
        ctx.addIssue({ code: 'custom', message: 'A column can be hidden only once', abort: true });
        return;
      }
      total += keys.length;
      for (const key of keys) {
        if (key.length > GROUP_KEY_MAX_LENGTH || parseGroupKey(key).kind === 'unreadable') {
          ctx.addIssue({
            code: 'custom',
            message: `Hidden column keys must be tagged keys of at most ${GROUP_KEY_MAX_LENGTH} characters`,
            abort: true,
          });
          return;
        }
      }
    }
    if (total > HIDDEN_COLUMNS_MAX_KEYS) {
      ctx.addIssue({
        code: 'custom',
        message: `Hide at most ${HIDDEN_COLUMNS_MAX_KEYS} columns in all`,
      });
    }
  });

/** The fields on their own: `readViewState` reads each with its schema, and falls back alone. */
const FIELDS = {
  version: z.literal(1),
  layout: z.enum(VIEW_LAYOUTS),
  grouping: groupingSchema,
  subGrouping: subGroupingSchema,
  ordering: orderingSchema,
  completedIssues: z.enum(COMPLETED_WINDOWS),
  showEmptyGroups: showEmptyGroupsSchema,
  showSubIssues: z.boolean(),
  groupCount: z.enum(VIEW_GROUP_COUNTS),
  properties: propertiesSchema,
  hiddenColumns: hiddenColumnsSchema,
} as const;

/** Whether two groupings are the same (label group ids compare without case). */
export function sameGrouping(a: ViewGrouping, b: ViewGrouping): boolean {
  if (typeof a === 'string' || typeof b === 'string') return a === b;
  return a.labelGroup.toLowerCase() === b.labelGroup.toLowerCase();
}

const viewStateObject = z.strictObject(FIELDS);

export const ViewStateSchema = viewStateObject.superRefine((state, ctx) => {
  if (state.subGrouping !== 'none' && sameGrouping(state.subGrouping, state.grouping)) {
    ctx.addIssue({
      code: 'custom',
      path: ['subGrouping'],
      message: 'Sub-grouping must differ from grouping',
    });
  }
  if (utf8Length(JSON.stringify(state)) > VIEW_STATE_MAX_BYTES) {
    ctx.addIssue({ code: 'custom', message: 'The view state is larger than 4 KB' });
  }
});
export type ViewState = z.infer<typeof viewStateObject>;

/** The "on" set of §3.8: the M1 list's columns, without Updated. */
const DEFAULT_PROPERTIES: ViewState['properties'] = VIEW_PROPERTIES.filter(
  (property) => property !== 'updatedAt',
);

Object.freeze(DEFAULT_PROPERTIES);

/** The built-in default: M1's list, unchanged until a user changes something (SPEC-020 §4.1.1). */
export const DEFAULT_VIEW_STATE: Readonly<ViewState> = Object.freeze({
  version: 1,
  layout: 'list',
  grouping: 'status',
  subGrouping: 'none',
  ordering: Object.freeze({ field: 'priority', reversed: false }),
  completedIssues: 'all',
  showEmptyGroups: Object.freeze({ list: false, board: false }),
  showSubIssues: true,
  groupCount: 'issues',
  properties: DEFAULT_PROPERTIES,
  hiddenColumns: Object.freeze({}),
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A copy, so a caller that edits what it read never edits `DEFAULT_VIEW_STATE`. */
function defaultState(): ViewState {
  return {
    ...DEFAULT_VIEW_STATE,
    ordering: { ...DEFAULT_VIEW_STATE.ordering },
    showEmptyGroups: { ...DEFAULT_VIEW_STATE.showEmptyGroups },
    properties: [...DEFAULT_VIEW_STATE.properties],
    hiddenColumns: {},
  };
}

/** Reads `properties` one by one: a property this version doesn't know is dropped (E22). */
function readProperties(
  value: unknown,
  fallback: ViewState['properties'],
): ViewState['properties'] {
  if (!Array.isArray(value)) return fallback;
  const result: ViewState['properties'] = [];
  for (const item of value as unknown[]) {
    const property = FIELDS.properties.element.safeParse(item);
    if (property.success && !result.includes(property.data)) result.push(property.data);
  }
  return result;
}

/**
 * The view state in a JSON value. Never throws, and the result always passes `ViewStateSchema`:
 * each missing or invalid field falls back to its default, unknown fields and unknown properties
 * are dropped, and a `subGrouping` equal to `grouping` reads as `none` (SPEC-020 §4.1, E22).
 * An over-size `hiddenColumns` reads as `{}`, not as a cut-down list (PLAN-020 S1).
 */
export function readViewState(json: unknown): ViewState {
  const record = isRecord(json) ? json : {};
  const state = defaultState();
  const layout = FIELDS.layout.safeParse(record['layout']);
  if (layout.success) state.layout = layout.data;
  const grouping = FIELDS.grouping.safeParse(record['grouping']);
  if (grouping.success) state.grouping = grouping.data;
  const subGrouping = FIELDS.subGrouping.safeParse(record['subGrouping']);
  // Equal to the grouping reads as none; so does an invalid value (the default).
  if (subGrouping.success && !sameGrouping(subGrouping.data, state.grouping)) {
    state.subGrouping = subGrouping.data;
  }
  const ordering = FIELDS.ordering.safeParse(record['ordering']);
  if (ordering.success) state.ordering = ordering.data;
  const completed = FIELDS.completedIssues.safeParse(record['completedIssues']);
  if (completed.success) state.completedIssues = completed.data;
  const empty = FIELDS.showEmptyGroups.safeParse(record['showEmptyGroups']);
  if (empty.success) state.showEmptyGroups = empty.data;
  const subIssues = FIELDS.showSubIssues.safeParse(record['showSubIssues']);
  if (subIssues.success) state.showSubIssues = subIssues.data;
  const groupCount = FIELDS.groupCount.safeParse(record['groupCount']);
  if (groupCount.success) state.groupCount = groupCount.data;
  state.properties = readProperties(record['properties'], state.properties);
  const hidden = FIELDS.hiddenColumns.safeParse(record['hiddenColumns']);
  if (hidden.success) {
    state.hiddenColumns = hidden.data;
    // The 4 KB limit covers the whole state: hidden columns are the only field that can grow.
    if (utf8Length(JSON.stringify(state)) > VIEW_STATE_MAX_BYTES) state.hiddenColumns = {};
  }
  return state;
}
