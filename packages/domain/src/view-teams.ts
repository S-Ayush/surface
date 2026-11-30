/**
 * The teams a view can match (SPEC-021 §5.4 item 1). It over-approximates and never misses a row:
 * only a `team` condition with `eq` or `in` that is a filter itself or a direct child of its root
 * `and` narrows. `neq`, `nin`, an `or`, a nested group and every other condition don't. Ids that
 * aren't replica teams drop out, so it reads the replica only and never names an invisible team.
 * That drop applies to workspace and personal views only: a team view is its own team, returned
 * whether or not the replica lists it (a team page always loads its team, §5.4 item 5).
 */
import type { Filter } from './filter/index.js';

export interface ViewTeamsInput {
  /** A team view's team: it is the only one. Null for a workspace or personal view. */
  readonly teamId: string | null;
  /** The filters ANDed, each judged alone (SPEC-021 §3.2 item 9): the built-in one and the saved. */
  readonly filters: readonly (Filter | null | undefined)[];
}

/** The team ids a `team` condition at this level allows, or undefined when it doesn't narrow. */
function narrowing(node: Filter): readonly unknown[] | undefined {
  if (!('field' in node) || node.field !== 'team') return undefined;
  if (node.op === 'eq') return [node.value];
  if (node.op === 'in' && Array.isArray(node.value)) return node.value;
  return undefined;
}

function constraintsOf(filter: Filter): readonly (readonly unknown[])[] {
  const own = narrowing(filter);
  if (own !== undefined) return [own];
  if (!('and' in filter) || !Array.isArray(filter.and)) return [];
  return filter.and.flatMap((child) => {
    const found = narrowing(child);
    return found === undefined ? [] : [found];
  });
}

/**
 * The replica teams (in the replica's order, each once) the view can match. `replicaTeamIds` are
 * the teams the user can see. A value that is no replica team's id matches nothing.
 */
export function teamsAViewCanMatch(
  view: ViewTeamsInput,
  replicaTeamIds: readonly string[],
): string[] {
  if (view.teamId !== null) return [view.teamId];
  const constraints = view.filters.flatMap((filter) =>
    filter === null || filter === undefined ? [] : constraintsOf(filter),
  );
  const allowed = constraints.map(
    (values) => new Set(values.flatMap((v) => (typeof v === 'string' ? [v.toLowerCase()] : []))),
  );
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of replicaTeamIds) {
    const lower = id.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    if (allowed.every((set) => set.has(lower))) result.push(id);
  }
  return result;
}
