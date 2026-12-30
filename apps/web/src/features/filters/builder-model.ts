// The Advanced filter builder's draft (SPEC-021 §3.11; PLAN-021 S15): pure edits on a tree of
// rows, addressed by path. The domain converts trees (`builderFromFilter`, `filterFromBuilder`);
// what is added here is a row with no value yet, which can't be applied (§7, §4.4 item 6).
import {
  FILTER_LIMITS,
  asRootGroup,
  builderFromFilter,
  chipsFromFilter,
  filterFromBuilder,
  filterFromChips,
  nodeFromChip,
  type BuilderRow,
  type Chip,
  type Filter,
} from '@surface/domain';

export type DraftRow =
  | DraftGroup
  | { readonly kind: 'condition'; readonly chip: Chip; readonly id?: number }
  | { readonly kind: 'empty'; readonly id?: number };

export interface DraftGroup {
  readonly kind: 'group';
  readonly logic: 'and' | 'or';
  readonly rows: readonly DraftRow[];
  readonly id?: number;
}

/** Where a row is: the index in each group from the root down. `[]` is the root group. */
export type RowPath = readonly number[];

// Names a row for as long as the builder is open, so the DOM (and focus) stays with its row.
let lastId = 0;
const newId = () => ++lastId;

function draftOf(row: BuilderRow): DraftRow {
  return row.kind === 'condition'
    ? { ...row, id: newId() }
    : { kind: 'group', logic: row.logic, rows: row.rows.map(draftOf), id: newId() };
}

/** The draft the builder opens on: the whole bar filter (§3.11 item 2). */
export function draftFromChips(chips: readonly Chip[]): DraftGroup {
  const filter = filterFromChips(chips);
  if (filter === undefined) return { kind: 'group', logic: 'and', rows: [] };
  const root = asRootGroup(builderFromFilter(filter));
  return { kind: 'group', logic: root.logic, rows: root.rows.map(draftOf) };
}

function updateGroup(
  group: DraftGroup,
  path: RowPath,
  change: (group: DraftGroup) => DraftGroup,
): DraftGroup {
  const [index, ...rest] = path;
  if (index === undefined) return change(group);
  return {
    ...group,
    rows: group.rows.map((row, i) =>
      i === index && row.kind === 'group' ? updateGroup(row, rest, change) : row,
    ),
  };
}

export function addRow(root: DraftGroup, group: RowPath, kind: 'empty' | 'group'): DraftGroup {
  const id = newId();
  const row: DraftRow = kind === 'empty' ? { kind, id } : { kind, logic: 'and', rows: [], id };
  return updateGroup(root, group, (held) => ({ ...held, rows: [...held.rows, row] }));
}

export function removeRow(root: DraftGroup, path: RowPath): DraftGroup {
  const index = path.at(-1);
  if (index === undefined) return root;
  return updateGroup(root, path.slice(0, -1), (held) => ({
    ...held,
    rows: held.rows.filter((_, i) => i !== index),
  }));
}

/** A chip with no value puts the row back to empty. */
export function setCondition(root: DraftGroup, path: RowPath, chip: Chip | undefined): DraftGroup {
  const index = path.at(-1);
  if (index === undefined) return root;
  const row: DraftRow =
    chip === undefined || nodeFromChip(chip) === undefined
      ? { kind: 'empty' }
      : { kind: 'condition', chip };
  return updateGroup(root, path.slice(0, -1), (held) => ({
    ...held,
    rows: held.rows.map((old, i) => (i === index ? { ...row, id: old.id ?? newId() } : old)),
  }));
}

export function switchLogic(root: DraftGroup, group: RowPath): DraftGroup {
  return updateGroup(root, group, (held) => ({
    ...held,
    logic: held.logic === 'and' ? 'or' : 'and',
  }));
}

/** The first row with no value, in reading order: where Apply sends focus. */
export function firstEmptyRow(group: DraftGroup, at: RowPath = []): RowPath | undefined {
  for (const [index, row] of group.rows.entries()) {
    const path = [...at, index];
    if (row.kind === 'empty') return path;
    if (row.kind === 'group') {
      const inner = firstEmptyRow(row, path);
      if (inner !== undefined) return inner;
    }
  }
  return undefined;
}

/** Levels of groups and number of nodes, counted as `FILTER_LIMITS` counts them. */
export function measureDraft(row: DraftRow): { depth: number; nodes: number } {
  if (row.kind !== 'group') return { depth: 0, nodes: 1 };
  let depth = 0;
  let nodes = 1;
  for (const child of row.rows) {
    const inner = measureDraft(child);
    depth = Math.max(depth, inner.depth);
    nodes += inner.nodes;
  }
  return { depth: depth + 1, nodes };
}

export const DEPTH_HINT = `Groups can be nested at most ${String(FILTER_LIMITS.maxDepth)} levels deep.`;
export const NODES_HINT = `A filter can hold at most ${String(FILTER_LIMITS.maxNodes)} conditions and groups.`;

/** Why a row can't be added to the group at `path`, if it can't (§3.11 item 6). */
export function addBlocked(
  root: DraftGroup,
  path: RowPath,
  kind: 'empty' | 'group',
): string | undefined {
  if (measureDraft(root).nodes >= FILTER_LIMITS.maxNodes) return NODES_HINT;
  // A group added inside the group at `path` sits at level path.length + 2.
  if (kind === 'group' && path.length + 2 > FILTER_LIMITS.maxDepth) return DEPTH_HINT;
  return undefined;
}

/** Empty groups are dropped and a group of one row is that row (§3.11 item 4). */
function tidy(filter: Filter): Filter | undefined {
  const logic = 'and' in filter ? 'and' : 'or' in filter ? 'or' : undefined;
  if (logic === undefined) return filter;
  const children = ('and' in filter ? filter.and : 'or' in filter ? filter.or : []).flatMap(
    (child) => tidy(child) ?? [],
  );
  const [only, ...more] = children;
  if (only === undefined) return undefined;
  if (more.length === 0) return only;
  return logic === 'and' ? { and: children } : { or: children };
}

/** The bar's chips after Apply. Only for a draft with no empty row. */
export function chipsFromDraft(root: DraftGroup): Chip[] {
  const toBuilder = (row: DraftRow): BuilderRow[] => {
    if (row.kind === 'empty') return [];
    if (row.kind === 'condition') return [row];
    return [{ kind: 'group', logic: row.logic, rows: row.rows.flatMap(toBuilder) }];
  };
  const [built] = toBuilder(root);
  const filter = built === undefined ? undefined : filterFromBuilder(built);
  const clean = filter === undefined ? undefined : tidy(filter);
  return clean === undefined ? [] : chipsFromFilter(clean);
}

const rowPath = (id: string): number[] => (id === '' ? [] : id.split('.').map(Number));

/** The group a `data-builder-row` id names, or holds: itself if a group, else its parent. */
export function groupPathOf(root: DraftGroup, id: string): RowPath {
  const path: number[] = [];
  let group = root;
  for (const index of rowPath(id)) {
    const row = group.rows[index];
    if (row?.kind !== 'group') break;
    group = row;
    path.push(index);
  }
  return path;
}

export function groupAt(root: DraftGroup, path: RowPath): DraftGroup {
  return path.reduce<DraftGroup>((group, index) => {
    const row = group.rows[index];
    return row?.kind === 'group' ? row : group;
  }, root);
}
