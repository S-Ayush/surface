// Which issues of a list are selected (SPEC-022 §3.1, §4.1; PLAN-022 S13). Pure. The selection
// holds issue ids in view order; the anchor is a row key, because an issue grouped by label has
// several rows (E44).

export interface SelectableRow {
  readonly rowKey: string;
  readonly issueId: string;
}

export interface Selection {
  /** In view order: the order of each issue's first row. No duplicates. */
  readonly ids: readonly string[];
  readonly anchor: string | null;
}

export const NO_SELECTION: Selection = { ids: [], anchor: null };

function inViewOrder(rows: readonly SelectableRow[], ids: ReadonlySet<string>): string[] {
  const ordered = new Set<string>();
  for (const row of rows) if (ids.has(row.issueId)) ordered.add(row.issueId);
  return [...ordered];
}

/** `X` and the checkbox: the row's issue in or out, and the row becomes the anchor. */
export function toggle(
  state: Selection,
  all: readonly SelectableRow[],
  row: SelectableRow,
): Selection {
  const ids = new Set(state.ids);
  if (!ids.delete(row.issueId)) ids.add(row.issueId);
  return { ids: inViewOrder(all, ids), anchor: row.rowKey };
}

/**
 * The issues of the rows from `from` to `to`, both included, over the rows a person can see
 * (headers and collapsed rows are not in `visible`). An end that isn't visible counts as the other.
 */
export function rangeTo(visible: readonly SelectableRow[], from: string, to: string): string[] {
  const a = visible.findIndex((row) => row.rowKey === from);
  const b = visible.findIndex((row) => row.rowKey === to);
  if (a < 0 && b < 0) return [];
  const start = a < 0 ? b : b < 0 ? a : Math.min(a, b);
  const end = a < 0 ? b : b < 0 ? a : Math.max(a, b);
  return [...new Set(visible.slice(start, end + 1).map((row) => row.issueId))];
}

/**
 * `Shift+X`, shift-click and `Shift+↓`/`↑`: adds the rows from the anchor to `to`. Without a
 * visible anchor, `fallback` (the row focused before the key, or the clicked row) becomes it.
 */
export function extendTo(
  state: Selection,
  all: readonly SelectableRow[],
  visible: readonly SelectableRow[],
  to: string,
  fallback: string,
): Selection {
  const anchor =
    state.anchor !== null && visible.some((row) => row.rowKey === state.anchor)
      ? state.anchor
      : fallback;
  const ids = new Set([...state.ids, ...rangeTo(visible, anchor, to)]);
  return { ids: inViewOrder(all, ids), anchor };
}

/** `Mod+A`: every issue the view lists, collapsed groups included (D5). */
export function selectAll(state: Selection, all: readonly SelectableRow[]): Selection {
  return { ids: [...new Set(all.map((row) => row.issueId))], anchor: state.anchor };
}

/** `Mod+Alt+A`: adds every issue of one group. */
export function selectGroup(
  state: Selection,
  all: readonly SelectableRow[],
  group: readonly SelectableRow[],
): Selection {
  const ids = new Set([...state.ids, ...group.map((row) => row.issueId)]);
  return { ids: inViewOrder(all, ids), anchor: state.anchor };
}

export const clear = (): Selection => NO_SELECTION;

/**
 * Drops the issues that left the view and puts the rest in the view's order. Returns `state`
 * itself when nothing changed, so React state stays stable.
 */
export function retain(state: Selection, all: readonly SelectableRow[]): Selection {
  if (state.ids.length === 0) return state;
  const ids = inViewOrder(all, new Set(state.ids));
  const same = ids.length === state.ids.length && ids.every((id, i) => id === state.ids[i]);
  return same ? state : { ids, anchor: state.anchor };
}

/**
 * The selection a list left behind when it opened an issue, taken back once by the same list
 * (§3.1 item 8: it survives the issue page round trip and clears on any other way out).
 */
const kept = new Map<string, Selection>();

export function keepSelection(listKey: string, state: Selection): void {
  if (state.ids.length > 0) kept.set(listKey, state);
}

export function takeSelection(listKey: string): Selection {
  return kept.get(listKey) ?? NO_SELECTION;
}

export function dropKeptSelection(listKey: string): void {
  kept.delete(listKey);
}
