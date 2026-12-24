/**
 * The chip model of the filter bar and its grammar (SPEC-021 §3.2 items 4 to 6, §4.6). A chip is
 * written as exactly one "chip-shaped" Filter node; any other node under the root shows as one
 * `advanced` chip that keeps its subtree. Pure: no `FilterSchema` check and no field resolution
 * (`resolveFilter` does those), so every function here accepts any tree.
 */
import type { Filter, FilterCondition } from './ast.js';

/** Fields a "values" chip can hold (§3.2 item 4). */
export const VALUE_CHIP_FIELDS = [
  'status',
  'priority',
  'assignee',
  'creator',
  'labels',
  'estimate',
  'team',
  'dueDate',
  // M3 (SPEC-030 to 033). A cycle chip may also hold `current`, `next` or `previous`.
  'project',
  'cycle',
  'milestone',
  // "No parent" and "is not No parent" (has one), and the yes-or-no `blocked` (SPEC-030 §6).
  'parent',
  'blocked',
] as const;
export type ValueChipField = (typeof VALUE_CHIP_FIELDS)[number];

/** Fields a date chip can hold: "before" / "after" a date or a duration. */
export const DATE_CHIP_FIELDS = [
  'dueDate',
  'createdAt',
  'updatedAt',
  'startedAt',
  'completedAt',
  'canceledAt',
] as const;
export type DateChipField = (typeof DATE_CHIP_FIELDS)[number];

export type ChipValue = string | number;

export type Chip =
  /**
   * "F is V", "is either of V1, V2", "is not …", "No F", "is either of No F, V…" and "is not
   * No F, V…". `noValue` is the "No F" choice (`exists`). Due date has no values: only "No due
   * date" and "is not No due date".
   */
  | {
      readonly kind: 'values';
      readonly field: ValueChipField;
      readonly negate: boolean;
      readonly noValue: boolean;
      readonly values: readonly ChipValue[];
    }
  /** Labels "include all of" two or more labels. */
  | { readonly kind: 'all'; readonly field: 'labels'; readonly values: readonly string[] }
  | {
      readonly kind: 'date';
      readonly field: DateChipField;
      readonly op: 'before' | 'after';
      readonly value: string;
    }
  | { readonly kind: 'title'; readonly value: string }
  /** Any other node of the tree, kept unchanged; it opens the builder. */
  | { readonly kind: 'advanced'; readonly filter: Filter };

interface ValueFieldRule {
  /** What the field's values are: ids (strings), numbers, or none (Due date). */
  readonly scalar: 'id' | 'number' | 'none';
  /** Whether the field offers "No F" (`exists`). */
  readonly noValue: boolean;
}

const VALUE_FIELD_RULES: Readonly<Record<ValueChipField, ValueFieldRule>> = {
  status: { scalar: 'id', noValue: false },
  priority: { scalar: 'number', noValue: false },
  assignee: { scalar: 'id', noValue: true },
  creator: { scalar: 'id', noValue: false },
  labels: { scalar: 'id', noValue: true },
  estimate: { scalar: 'number', noValue: true },
  team: { scalar: 'id', noValue: false },
  dueDate: { scalar: 'none', noValue: true },
  project: { scalar: 'id', noValue: true },
  cycle: { scalar: 'id', noValue: true },
  milestone: { scalar: 'id', noValue: true },
  parent: { scalar: 'none', noValue: true },
  // A yes-or-no field: the chip holds no value, and `negate` is "is not Yes" (`blocked` is false).
  blocked: { scalar: 'none', noValue: true },
};

/** `blocked` is a boolean, not a reference: its chip is written `eq true` or `eq false`. */
const isFlagField = (field: string): boolean => field === 'blocked';

function isValueChipField(field: string): field is ValueChipField {
  return VALUE_CHIP_FIELDS.some((f) => f === field);
}
function isDateChipField(field: string): field is DateChipField {
  return DATE_CHIP_FIELDS.some((f) => f === field);
}

function scalarFits(field: ValueChipField, value: unknown): value is ChipValue {
  const { scalar } = VALUE_FIELD_RULES[field];
  if (scalar === 'id') return typeof value === 'string';
  if (scalar === 'number') return typeof value === 'number';
  return false;
}

function isCondition(node: Filter): node is FilterCondition {
  return !('and' in node) && !('or' in node);
}

/** The "is" or "is not" node of one or more values: `eq`/`neq` for one, `in`/`nin` for more. */
function valuesNode(field: ValueChipField, negate: boolean, values: readonly ChipValue[]): Filter {
  const [only] = values;
  if (values.length === 1 && only !== undefined) {
    return { field, op: negate ? 'neq' : 'eq', value: only };
  }
  return { field, op: negate ? 'nin' : 'in', value: [...values] };
}

/**
 * The node a chip is written as (§3.2 item 6), or `undefined` for a chip that can't be written
 * yet (no values and no "No F", or values the field doesn't take). `filterFromChips` leaves those
 * out, so a half-built chip never reaches a filter.
 */
export function nodeFromChip(chip: Chip): Filter | undefined {
  switch (chip.kind) {
    case 'advanced':
      return chip.filter;
    case 'title':
      return { field: 'title', op: 'contains', value: chip.value };
    case 'date':
      return { field: chip.field, op: chip.op === 'before' ? 'lt' : 'gt', value: chip.value };
    case 'all': {
      const [only] = chip.values;
      if (chip.values.length === 1 && only !== undefined) {
        return { field: 'labels', op: 'eq', value: only };
      }
      if (chip.values.length === 0) return undefined;
      return { and: chip.values.map((value) => ({ field: 'labels', op: 'eq', value })) };
    }
    case 'values': {
      const rule = VALUE_FIELD_RULES[chip.field];
      if (chip.noValue && !rule.noValue) return undefined;
      if (isFlagField(chip.field)) {
        return chip.noValue && chip.values.length === 0
          ? { field: chip.field, op: 'eq', value: !chip.negate }
          : undefined;
      }
      if (!chip.values.every((v) => scalarFits(chip.field, v))) return undefined;
      if (chip.values.length === 0) {
        return chip.noValue ? { field: chip.field, op: 'exists', value: chip.negate } : undefined;
      }
      const isNode = valuesNode(chip.field, chip.negate, chip.values);
      if (!chip.noValue) return isNode;
      return chip.negate
        ? { and: [{ field: chip.field, op: 'exists', value: true }, isNode] }
        : { or: [{ field: chip.field, op: 'exists', value: false }, isNode] };
    }
  }
}

/** A leaf condition as a chip, or undefined when it is not the canonical node of any chip. */
function chipOfCondition(node: FilterCondition): Chip | undefined {
  const { field, op, value } = node;
  if ((op === 'lt' || op === 'gt') && isDateChipField(field) && typeof value === 'string') {
    return { kind: 'date', field, op: op === 'lt' ? 'before' : 'after', value };
  }
  if (field === 'title' && op === 'contains' && typeof value === 'string') {
    return { kind: 'title', value };
  }
  if (!isValueChipField(field)) return undefined;
  if (isFlagField(field)) {
    return op === 'eq' && typeof value === 'boolean'
      ? { kind: 'values', field, negate: !value, noValue: true, values: [] }
      : undefined;
  }
  if (op === 'exists') {
    if (typeof value !== 'boolean' || !VALUE_FIELD_RULES[field].noValue) return undefined;
    return { kind: 'values', field, negate: value, noValue: true, values: [] };
  }
  if (op === 'eq' || op === 'neq') {
    if (!scalarFits(field, value)) return undefined;
    return { kind: 'values', field, negate: op === 'neq', noValue: false, values: [value] };
  }
  if (op === 'in' || op === 'nin') {
    // One value is written `eq`, so `in` with fewer than two is not canonical.
    if (!Array.isArray(value) || value.length < 2) return undefined;
    if (!value.every((v) => scalarFits(field, v))) return undefined;
    return { kind: 'values', field, negate: op === 'nin', noValue: false, values: [...value] };
  }
  return undefined;
}

/** `{field, exists: <flag>}` on a field with "No F"; the field's name, else undefined. */
function existsField(node: Filter, flag: boolean): ValueChipField | undefined {
  if (!isCondition(node) || node.op !== 'exists' || node.value !== flag) return undefined;
  return isValueChipField(node.field) && VALUE_FIELD_RULES[node.field].noValue
    ? node.field
    : undefined;
}

/** The "is" (or "is not") node of a values chip, read as a chip on `field`. */
function valuesChipOn(node: Filter, field: ValueChipField, negate: boolean): Chip | undefined {
  if (!isCondition(node) || node.field !== field) return undefined;
  const chip = chipOfCondition(node);
  return chip?.kind === 'values' && !chip.noValue && chip.negate === negate ? chip : undefined;
}

/** The chip a node is the canonical node of, or `undefined` when it is not chip-shaped. */
export function chipOfNode(node: Filter): Chip | undefined {
  if (isCondition(node)) return chipOfCondition(node);
  if ('or' in node) {
    const [first, second, ...rest] = node.or;
    if (first === undefined || second === undefined || rest.length > 0) return undefined;
    const field = existsField(first, false);
    if (field === undefined) return undefined;
    const chip = valuesChipOn(second, field, false);
    return chip?.kind === 'values' ? { ...chip, noValue: true } : undefined;
  }
  const [first, second, ...rest] = node.and;
  if (first === undefined) return undefined;
  if (second !== undefined && rest.length === 0) {
    const field = existsField(first, true);
    if (field !== undefined) {
      const chip = valuesChipOn(second, field, true);
      return chip?.kind === 'values' ? { ...chip, noValue: true } : undefined;
    }
  }
  // "Includes all of": two or more `eq` conditions on labels.
  const values: string[] = [];
  for (const child of node.and) {
    if (!isCondition(child) || child.field !== 'labels' || child.op !== 'eq') return undefined;
    if (typeof child.value !== 'string') return undefined;
    values.push(child.value);
  }
  return values.length >= 2 ? { kind: 'all', field: 'labels', values } : undefined;
}

/** Whether a node is the canonical node of some chip (§3.2 item 6). */
export function isChipShaped(node: Filter): boolean {
  return chipOfNode(node) !== undefined;
}

/** A chip as the bar shows it: the chip of a node, else one `advanced` chip that keeps the node. */
function chipOrAdvanced(node: Filter): Chip {
  return chipOfNode(node) ?? { kind: 'advanced', filter: node };
}

/**
 * The chips of a filter. A root `and` is read child by child; a root that isn't an `and` reads as
 * the bar's whole filter, one chip (§3.11 item 5). No filter, or an empty root `and`, has no chips.
 */
export function chipsFromFilter(filter: Filter | undefined): Chip[] {
  if (filter === undefined) return [];
  if ('and' in filter) return filter.and.map(chipOrAdvanced);
  return [chipOrAdvanced(filter)];
}

/**
 * The canonical filter of a chip list: a root `and` of the chips' nodes, in bar order; `undefined`
 * for no chips. A chip that can't be written yet (`nodeFromChip`) is left out.
 */
export function filterFromChips(chips: readonly Chip[]): Filter | undefined {
  const nodes: Filter[] = [];
  for (const chip of chips) {
    const node = nodeFromChip(chip);
    if (node !== undefined) nodes.push(node);
  }
  return nodes.length === 0 ? undefined : { and: nodes };
}

/** Structural equality of two Filter trees (key order and array order as written). */
export function filtersEqual(a: Filter, b: Filter): boolean {
  if ('and' in a) {
    return (
      'and' in b &&
      a.and.length === b.and.length &&
      a.and.every((c, i) => filtersEqualAt(c, b.and, i))
    );
  }
  if ('or' in a) {
    return (
      'or' in b && a.or.length === b.or.length && a.or.every((c, i) => filtersEqualAt(c, b.or, i))
    );
  }
  if ('and' in b || 'or' in b) return false;
  if (a.field !== b.field || a.op !== b.op) return false;
  const [x, y] = [a.value, b.value];
  if (Array.isArray(x)) {
    return Array.isArray(y) && x.length === y.length && x.every((v, i) => v === y[i]);
  }
  return x === y;
}

function filtersEqualAt(a: Filter, others: readonly Filter[], index: number): boolean {
  const other = others[index];
  return other !== undefined && filtersEqual(a, other);
}
