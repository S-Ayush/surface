/**
 * The tagged group keys of a view's `hiddenColumns` (SPEC-020 §4.1). A key says which board column
 * it names, and a tag keeps the kinds apart: a label called `none` is `label:none`, never the
 * No-value key `none`, and a status named `a:b` is `status:started:a:b`.
 *
 * - `id:<uuid>`: a group identified by an id (a team-view status, a user, a team, a project, a
 *   cycle, a parent issue). Label and label group columns are `label:<name>`, never `id:`
 * - `status:<category>:<name>`: a named status group, one per name and category
 * - `label:<name>`: a label column that merges same-name labels across teams
 * - `none`: the No-value group
 * - `value:<v>`: a value that is neither an id nor a name (a status category, a priority number)
 *
 * `parseGroupKey` is the one parser: SPEC-021's scope check calls it too (SPEC-021 §4.4).
 */
import { z } from 'zod';
import { isStatusCategory, type StatusCategory } from './status-category.js';

/** A group key is at most this long: `status:completed:` plus a 50-character name is 67. */
export const GROUP_KEY_MAX_LENGTH = 100;

export const NONE_KEY = 'none';

/** The groupings that have columns to hide (a board with no grouping has one column). */
export const GROUPING_KEY_NAMES = [
  'status',
  'statusType',
  'assignee',
  'priority',
  'label',
  'team',
  'project',
  'cycle',
  'parent',
] as const;
export type GroupingKeyName = (typeof GROUPING_KEY_NAMES)[number];

export const idKey = (id: string): string => `id:${id}`;
export const namedStatusKey = (category: StatusCategory, name: string): string =>
  `status:${category}:${name}`;
export const labelNameKey = (name: string): string => `label:${name}`;
export const valueKey = (value: string | number): string => `value:${value}`;

/** The key of a grouping in `hiddenColumns`: its name, or `labelGroup:<id>`. */
export function groupingKeyOf(grouping: GroupingKeyName | { readonly labelGroup: string }): string {
  return typeof grouping === 'string' ? grouping : `labelGroup:${grouping.labelGroup}`;
}

export type ParsedGroupKey =
  | { readonly kind: 'id'; readonly id: string }
  | { readonly kind: 'status'; readonly category: StatusCategory; readonly name: string }
  | { readonly kind: 'label'; readonly name: string }
  | { readonly kind: 'none' }
  | { readonly kind: 'value'; readonly value: string }
  | { readonly kind: 'unreadable' };

const UNREADABLE = { kind: 'unreadable' } as const;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const UUID = z.uuid();

// Postgres jsonb holds neither NUL nor unpaired surrogates (the same rule as filter strings).
export const isStorableText = (text: string): boolean =>
  !text.includes('\u0000') && !LONE_SURROGATE.test(text);

/**
 * Splits a tagged key: `status:<category>:<name>` at the first two colons only, every other tag at
 * the first colon, so a name may hold colons. Anything else is `unreadable`; the length limit is
 * the schema's job, not this parser's.
 */
export function parseGroupKey(key: string): ParsedGroupKey {
  if (!isStorableText(key)) return UNREADABLE;
  if (key === NONE_KEY) return { kind: 'none' };
  const first = key.indexOf(':');
  if (first < 0) return UNREADABLE;
  const tag = key.slice(0, first);
  const rest = key.slice(first + 1);
  switch (tag) {
    case 'id':
      return UUID.safeParse(rest).success ? { kind: 'id', id: rest } : UNREADABLE;
    case 'status': {
      const second = rest.indexOf(':');
      if (second < 0) return UNREADABLE;
      const category = rest.slice(0, second);
      const name = rest.slice(second + 1);
      return isStatusCategory(category) && name !== ''
        ? { kind: 'status', category, name }
        : UNREADABLE;
    }
    case 'label':
      return rest === '' ? UNREADABLE : { kind: 'label', name: rest };
    case 'value':
      return rest === '' ? UNREADABLE : { kind: 'value', value: rest };
    default:
      return UNREADABLE;
  }
}

export type ParsedGroupingKey =
  | { readonly kind: 'grouping'; readonly name: GroupingKeyName }
  | { readonly kind: 'labelGroup'; readonly id: string }
  | { readonly kind: 'unreadable' };

/** Reads a `hiddenColumns` object key: a grouping name, or `labelGroup:<uuid>`. */
export function parseGroupingKey(key: string): ParsedGroupingKey {
  const name = GROUPING_KEY_NAMES.find((candidate) => candidate === key);
  if (name !== undefined) return { kind: 'grouping', name };
  if (key.startsWith('labelGroup:')) {
    const id = key.slice('labelGroup:'.length);
    if (UUID.safeParse(id).success) return { kind: 'labelGroup', id };
  }
  return UNREADABLE;
}
