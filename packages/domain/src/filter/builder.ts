/**
 * The Advanced filter builder's model (SPEC-021 §3.11 items 3 to 5, §4.6): rows and groups, and
 * the exact conversion to and from a Filter tree. Pure; the builder is never run on API or URL
 * trees (E25), so an empty group stays what it is.
 */
import type { Filter } from './ast.js';
import { chipOfNode, nodeFromChip, type Chip } from './chips.js';

export type BuilderRow = BuilderGroup | BuilderCondition;

/** A group: "All of" (`and`) or "Any of" (`or`), then its rows. It may be empty (E25). */
export interface BuilderGroup {
  readonly kind: 'group';
  readonly logic: 'and' | 'or';
  readonly rows: readonly BuilderRow[];
}

/**
 * A condition is exactly a chip. A leaf the chips don't cover (a field or operator outside the
 * §3.2 table) is an `advanced` chip that holds that leaf.
 */
export interface BuilderCondition {
  readonly kind: 'condition';
  readonly chip: Chip;
}

function rowOfNode(node: Filter): BuilderRow {
  const chip = chipOfNode(node);
  if (chip !== undefined) return { kind: 'condition', chip };
  return groupOrLeaf(node);
}

function groupOrLeaf(node: Filter): BuilderRow {
  if ('and' in node) return { kind: 'group', logic: 'and', rows: node.and.map(rowOfNode) };
  if ('or' in node) return { kind: 'group', logic: 'or', rows: node.or.map(rowOfNode) };
  return { kind: 'condition', chip: { kind: 'advanced', filter: node } };
}

/**
 * The builder's rows for a filter. The root is always a group when the filter is an `and` or an
 * `or` (even a chip-shaped one, so the builder opens on its root group); below the root, a
 * chip-shaped node is a condition row and any other `and` or `or` a group. A bare root condition
 * is one condition row: `asRootGroup` wraps it for the UI.
 */
export function builderFromFilter(filter: Filter): BuilderRow {
  return groupOrLeaf(filter);
}

/**
 * The tree a builder row stands for. A condition whose chip can't be written yet is left out of
 * its group; a root condition like that gives `undefined`.
 */
export function filterFromBuilder(row: BuilderRow): Filter | undefined {
  if (row.kind === 'condition') return nodeFromChip(row.chip);
  const children: Filter[] = [];
  for (const child of row.rows) {
    const node = filterFromBuilder(child);
    if (node !== undefined) children.push(node);
  }
  return row.logic === 'and' ? { and: children } : { or: children };
}

/** The root group the builder edits: a lone condition row sits in an "All of" group. */
export function asRootGroup(row: BuilderRow): BuilderGroup {
  return row.kind === 'group' ? row : { kind: 'group', logic: 'and', rows: [row] };
}
