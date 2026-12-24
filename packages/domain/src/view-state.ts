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
import { GROUP_KEY_MAX_LENGTH, isStorableText, parseGroupingKey } from './view-state-keys.js';

export const VIEW_LAYOUTS = ['list', 'board'] as const;

/**
 * Groupings that name no id in the state itself. `project` and `cycle` are M3's (SPEC-020 §3.10);
 * `parent` is still to come.
 */
export const VIEW_PLAIN_GROUPINGS = [
  'none',
  'status',
  'statusType',
  'assignee',
  'priority',
  'label',
  'team',
  'project',
  'cycle',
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
  'project',
  'cycle',
  'milestone',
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

/**
 * Whether `value` is a valid `hiddenColumns`: a plain object from a known grouping name (or
 * `labelGroup:<uuid>`) to lists of keys. A key is any text of at most 100 characters (UTF-16 units,
 * like the name limits) that Postgres can store; one that names nothing is kept, so SPEC-021 §4.4's
 * scope check can answer it like an unknown name (PLAN-020 S1). Repeats are allowed and count
 * towards the 64 keys. `__proto__` is no grouping name, so it is refused here instead of being
 * dropped by the parser, and this check never copies, so the size is measured on what was given.
 */
function isHiddenColumns(value: unknown): value is Record<string, string[]> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  let total = 0;
  for (const grouping of Reflect.ownKeys(value)) {
    if (typeof grouping !== 'string' || parseGroupingKey(grouping).kind === 'unreadable') {
      return false;
    }
    const keys: unknown = Reflect.get(value, grouping);
    if (!Array.isArray(keys)) return false;
    total += keys.length;
    if (total > HIDDEN_COLUMNS_MAX_KEYS) return false;
    for (let i = 0; i < keys.length; i++) {
      const key: unknown = keys[i];
      if (typeof key !== 'string' || key.length > GROUP_KEY_MAX_LENGTH || !isStorableText(key)) {
        return false;
      }
    }
  }
  return true;
}

const hiddenColumnsSchema = z.custom<Record<string, string[]>>(isHiddenColumns, {
  message: `Hidden columns must name known groupings, at most ${HIDDEN_COLUMNS_MAX_KEYS} keys in all, each key at most ${GROUP_KEY_MAX_LENGTH} characters`,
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

/** Properties that are off until a person turns them on (SPEC-020 §3.8). */
const DEFAULT_OFF: readonly ViewState['properties'][number][] = [
  'updatedAt',
  'project',
  'cycle',
  'milestone',
];

/** The "on" set of §3.8: the M1 list's columns, without Updated or the planning properties. */
const DEFAULT_PROPERTIES: ViewState['properties'] = VIEW_PROPERTIES.filter(
  (property) => !DEFAULT_OFF.includes(property),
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

/**
 * Reads `properties`: names this version doesn't know are dropped first (E22), so an empty result
 * is valid; then a known name that repeats makes the field invalid, and it falls back to the
 * default (AC-1; the strict schema refuses repeats the same way).
 */
function readProperties(
  value: unknown,
  fallback: ViewState['properties'],
): ViewState['properties'] {
  if (!Array.isArray(value)) return fallback;
  const result: ViewState['properties'] = [];
  for (const item of value as unknown[]) {
    const property = FIELDS.properties.element.safeParse(item);
    if (!property.success) continue;
    if (result.includes(property.data)) return fallback;
    result.push(property.data);
  }
  return result;
}

/**
 * The view state in a JSON value. Never throws, and the result always passes `ViewStateSchema`:
 * each missing or invalid field falls back to its default, unknown fields and unknown properties
 * are dropped, and a `subGrouping` equal to `grouping` reads as `none` (SPEC-020 §4.1, E22).
 * An invalid `hiddenColumns` (wrong type, unknown grouping, a key over 100 characters, more than
 * 64 keys, or a state over 4 KB) reads as `{}`, not as a cut-down list (AC-1, PLAN-020 S1).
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
    // A copy: the caller may edit what it read, and the input must stay as it was.
    state.hiddenColumns = Object.fromEntries(
      Object.entries(hidden.data).map(([grouping, keys]) => [grouping, [...keys]]),
    );
    // The 4 KB limit covers the whole state: hidden columns are the only field that can grow.
    if (utf8Length(JSON.stringify(state)) > VIEW_STATE_MAX_BYTES) state.hiddenColumns = {};
  }
  return state;
}
