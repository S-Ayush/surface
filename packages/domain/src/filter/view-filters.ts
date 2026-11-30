/**
 * How a page's filters combine (SPEC-021 §3.1, §3.3 item 4, §3.4 items 2 and 7, §4.6): the
 * built-in filter of a tab, the saved filter of a view, the `?filter` value and the bar's chips.
 * Pure.
 */
import { FILTER_LIMITS, type Filter } from './ast.js';
import { chipsFromFilter, filterFromChips, filtersEqual, type Chip } from './chips.js';

/** The team Issues page's tabs (§3.1). */
export type BuiltInTab = 'all' | 'active' | 'backlog';

/** The filter a tab applies on its own, not shown as a chip (§3.1's table). */
export function builtInFilter(tab: BuiltInTab): Filter | undefined {
  switch (tab) {
    case 'all':
      return undefined;
    case 'active':
      return { field: 'status.category', op: 'in', value: ['unstarted', 'started'] };
    case 'backlog':
      return { field: 'status.category', op: 'eq', value: 'backlog' };
  }
}

/**
 * The filter the bar shows: `urlFilter` when `?filter` is present (an empty `{and: []}`
 * included), else the view's saved filter.
 *
 * Callers pass the result of `urlFilterFor(chips, saved)`, never `filterFromChips(chips)`: an
 * `undefined` here means "the saved filter", so passing the bar's own filter would bring the saved
 * chips back after the user removed every one (E51). `urlFilterFor` writes `{and: []}` then.
 */
export function effectiveFilter(
  saved: Filter | undefined,
  urlFilter: Filter | undefined,
): Filter | undefined {
  return urlFilter ?? saved;
}

/**
 * The filters to AND, each evaluated on its own so no combined tree can pass `FILTER_LIMITS`
 * (§3.2 item 9): the built-in filter, then the effective one, without the missing ones.
 */
export function viewParts(
  builtIn: Filter | undefined,
  saved: Filter | undefined,
  urlFilter: Filter | undefined,
): Filter[] {
  const parts: Filter[] = [];
  if (builtIn !== undefined) parts.push(builtIn);
  const effective = effectiveFilter(saved, urlFilter);
  if (effective !== undefined) parts.push(effective);
  return parts;
}

/**
 * What `?filter` holds for the bar's chips on a view with a saved filter (§3.3 item 4):
 * - `undefined` when the chips' canonical filter equals the canonical form of `saved`;
 * - `{and: []}` when there are no chips and `saved` isn't empty, because a missing `?filter`
 *   means "the saved filter" and must not come back after a reload (E51);
 * - else the chips' filter.
 */
export function urlFilterFor(
  chips: readonly Chip[],
  saved: Filter | undefined,
): Filter | undefined {
  const bar = filterFromChips(chips);
  const savedCanonical = filterFromChips(chipsFromFilter(saved));
  if (bar === undefined) return savedCanonical === undefined ? undefined : { and: [] };
  if (savedCanonical !== undefined && filtersEqual(bar, savedCanonical)) return undefined;
  return bar;
}

/** What `view.create` and `view.update` store for the bar's chips (no chips: `{and: []}`). */
export function storedFilter(chips: readonly Chip[]): Filter {
  return filterFromChips(chips) ?? { and: [] };
}

/** How many levels of groups and how many nodes a filter has, counted as `FilterSchema` does. */
export function measureFilter(filter: Filter): { depth: number; nodes: number } {
  let depth = 0;
  let nodes = 0;
  const stack: { node: Filter; level: number }[] = [{ node: filter, level: 0 }];
  for (let item = stack.pop(); item !== undefined; item = stack.pop()) {
    nodes += 1;
    const children =
      'and' in item.node ? item.node.and : 'or' in item.node ? item.node.or : undefined;
    if (children === undefined) continue;
    depth = Math.max(depth, item.level + 1);
    for (const child of children) stack.push({ node: child, level: item.level + 1 });
  }
  return { depth, nodes };
}

export type FilterForSave = { readonly filter: Filter } | { readonly tooLarge: 'depth' | 'nodes' };

/**
 * The one tree a view stores when it is saved from a page with a built-in filter (§3.4 item 2).
 * No built-in filter: the bar's filter, or `{and: []}`. Else the built-in filter goes first in
 * the root `and` (no new level, one more node), or around a root that isn't an `and` (a new
 * level and two more nodes). A tree past `FILTER_LIMITS` gives `{tooLarge}` and nothing is sent;
 * the depth is checked first.
 */
export function filterForSave(builtIn: Filter | undefined, bar: Filter | undefined): FilterForSave {
  let filter: Filter;
  if (builtIn === undefined) filter = bar ?? { and: [] };
  else if (bar === undefined) filter = { and: [builtIn] };
  else filter = 'and' in bar ? { and: [builtIn, ...bar.and] } : { and: [builtIn, bar] };
  const { depth, nodes } = measureFilter(filter);
  if (depth > FILTER_LIMITS.maxDepth) return { tooLarge: 'depth' };
  if (nodes > FILTER_LIMITS.maxNodes) return { tooLarge: 'nodes' };
  return { filter };
}
