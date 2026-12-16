/**
 * Parent and sub-issue rules (SPEC-030 §4.1, §5.2; INV-09). Pure: the server's handlers call them
 * under the `issue-tree` lock, and the client's `optimistic` calls them over the replica.
 *
 * Depth is the number of ancestors: a top-level issue has depth 0, its sub-issue depth 1. No
 * issue may have a depth over `MAX_PARENT_DEPTH`.
 */

export const MAX_PARENT_DEPTH = 10;

export const PARENT_MESSAGES = {
  self: "An issue can't be its own parent. Pick another issue",
  cycle: 'That issue is a sub-issue of this one. Pick a parent outside its sub-issues',
  tooDeep: `Sub-issues can be nested ${String(MAX_PARENT_DEPTH)} levels deep. Pick a parent higher up`,
  /** SPEC-030 §5.2. */
  scope: 'Pick a parent from this team or a public team',
} as const;

export type ParentProblem = 'self' | 'cycle' | 'tooDeep';

/**
 * Why `issueId` can't get the parent at the start of `parentChain`, or undefined if it can.
 *
 * - `parentChain`: the new parent's id, then its parent's, and so on up to its root.
 * - `subtreeHeight`: how many levels of descendants `issueId` has (0 for none, 1 for children
 *   only). They move with it, so they count against the depth.
 */
export function parentChangeProblem(
  issueId: string,
  parentChain: readonly string[],
  subtreeHeight: number,
): ParentProblem | undefined {
  if (parentChain[0] === issueId) return 'self';
  if (parentChain.includes(issueId)) return 'cycle';
  if (parentChain.length + subtreeHeight > MAX_PARENT_DEPTH) return 'tooDeep';
  return undefined;
}

/** The tree as a map from an issue's id to its parent's id (null or absent for a top-level one). */
export type ParentMap = ReadonlyMap<string, string | null>;

/**
 * `id` and its ancestors, nearest first. Stops at a repeated id, so bad data ends the walk
 * instead of hanging it.
 */
export function ancestorChain(parents: ParentMap, id: string): string[] {
  const chain: string[] = [];
  const seen = new Set<string>();
  let current: string | null | undefined = id;
  while (current !== null && current !== undefined && !seen.has(current)) {
    seen.add(current);
    chain.push(current);
    current = parents.get(current);
  }
  return chain;
}

/** The descendants of `id` (not `id` itself), level by level. */
export function descendantLevels(parents: ParentMap, id: string): string[][] {
  const children = new Map<string, string[]>();
  for (const [child, parent] of parents) {
    if (parent === null) continue;
    const list = children.get(parent);
    if (list === undefined) children.set(parent, [child]);
    else list.push(child);
  }
  const levels: string[][] = [];
  const seen = new Set([id]);
  let level = [id];
  for (;;) {
    const next: string[] = [];
    for (const node of level) {
      for (const child of children.get(node) ?? []) {
        if (seen.has(child)) continue;
        seen.add(child);
        next.push(child);
      }
    }
    if (next.length === 0) return levels;
    levels.push(next);
    level = next;
  }
}

/** `parentChangeProblem` over a `ParentMap`. Removing a parent (null) is always allowed. */
export function parentChangeProblemIn(
  parents: ParentMap,
  issueId: string,
  parentId: string | null,
): ParentProblem | undefined {
  if (parentId === null) return undefined;
  return parentChangeProblem(
    issueId,
    ancestorChain(parents, parentId),
    descendantLevels(parents, issueId).length,
  );
}

/**
 * Whether a parent in `parentTeam` is allowed for a child in `childTeamId` (SPEC-030 §5.2): the
 * same team, or a public team. `parentId` is a column on the child, so everyone who sees the
 * child sees it.
 */
export function parentScopeAllows(
  childTeamId: string,
  parentTeam: { readonly id: string; readonly private: boolean },
): boolean {
  return parentTeam.id === childTeamId || !parentTeam.private;
}
