import type { Filter } from './ast.js';

/**
 * What the builder's **Apply** stores (SPEC-021 §3.11 item 4, §4.6): empty groups are dropped and
 * a group left with one row is replaced by that row. `undefined` when no condition is left
 * (Apply then clears the bar). Idempotent.
 *
 * Run only on what the user built in the builder, never on a tree from the API or a URL (E25):
 * dropping an empty `and` (true) from an `or`, or an empty `or` (false) from an `and`, changes
 * what matches. In the builder that group is one the user added and left empty. Replacing a
 * one-row group by its row never changes what matches.
 */
export function normalizeFilter(filter: Filter): Filter | undefined {
  if (!('and' in filter) && !('or' in filter)) return filter;
  const isAnd = 'and' in filter;
  const children: Filter[] = [];
  for (const child of isAnd ? filter.and : filter.or) {
    const normalized = normalizeFilter(child);
    if (normalized !== undefined) children.push(normalized);
  }
  const [only] = children;
  if (only === undefined) return undefined;
  if (children.length === 1) return only;
  return isAnd ? { and: children } : { or: children };
}
