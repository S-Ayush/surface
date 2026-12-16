/**
 * A board as data (SPEC-020 §3.2; PLAN-020 S18): columns are the view's grouping, lanes its
 * sub-grouping, both from `groupIssues`, so a board and a list on one state hold the same issues.
 */
import type { DisplayGroup, DisplayIssue } from '@surface/domain';

export interface BoardColumnModel<I extends DisplayIssue> {
  /** The tagged group key: what `hiddenColumns` stores. */
  readonly key: string;
  readonly name: string;
  readonly count: number;
  readonly estimateSum: number;
  readonly ref: DisplayGroup<I>['ref'];
}

export interface BoardLaneModel<I extends DisplayIssue> {
  /** Null on a board without swimlanes. */
  readonly key: string | null;
  readonly name: string;
  readonly count: number;
  /** Per visible column, in column order. */
  readonly cells: readonly (readonly I[])[];
}

export interface BoardModel<I extends DisplayIssue> {
  readonly columns: readonly BoardColumnModel<I>[];
  readonly hidden: readonly BoardColumnModel<I>[];
  readonly lanes: readonly BoardLaneModel<I>[];
}

export function buildBoard<I extends DisplayIssue>(
  groups: readonly DisplayGroup<I>[],
  hiddenKeys: readonly string[],
): BoardModel<I> {
  const hiddenSet = new Set(hiddenKeys);
  const describe = (group: DisplayGroup<I>): BoardColumnModel<I> => ({
    key: group.key,
    name: group.name,
    count: group.count,
    estimateSum: group.estimateSum,
    ref: group.ref,
  });
  const visible = groups.filter((group) => !hiddenSet.has(group.key));
  const hidden = groups.filter((group) => hiddenSet.has(group.key)).map(describe);
  const columns = visible.map(describe);

  if (!visible.some((group) => group.subGroups !== null)) {
    return {
      columns,
      hidden,
      lanes: [
        {
          key: null,
          name: '',
          count: visible.reduce((sum, group) => sum + group.count, 0),
          cells: visible.map((group) => group.rows.map((row) => row.issue)),
        },
      ],
    };
  }

  // Lanes are the sub-groups of every visible column, each once. Every column's sub-groups come
  // in one order, so merging them in first-seen order keeps that order where columns agree.
  const order: { key: string; name: string }[] = [];
  for (const group of visible) {
    let after = -1;
    for (const sub of group.subGroups ?? []) {
      const at = order.findIndex((lane) => lane.key === sub.key);
      if (at >= 0) after = at;
      else order.splice(++after, 0, { key: sub.key, name: sub.name });
    }
  }
  return {
    columns,
    hidden,
    lanes: order.map(({ key, name }) => {
      const cells = visible.map(
        (group) =>
          group.subGroups?.find((sub) => sub.key === key)?.rows.map((row) => row.issue) ?? [],
      );
      return { key, name, count: cells.reduce((sum, cell) => sum + cell.length, 0), cells };
    }),
  };
}
