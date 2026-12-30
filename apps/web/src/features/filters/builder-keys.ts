// The Advanced filter tree's keys (SPEC-021 §3.11 item 7): the pure parts.

/** The buttons of a row that the left and right arrows walk. */
export const TREE_PART = 'button:not([disabled])';

/** The rows and group headers in reading order. */
export function rowsInOrder(tree: ParentNode): HTMLElement[] {
  return [...tree.querySelectorAll<HTMLElement>('[role="treeitem"]')];
}

/** The next index, stopping at both ends. From outside (-1), forward starts at the first. */
export function stepIndex(from: number, step: 1 | -1, length: number): number {
  return Math.min(Math.max(from + step, 0), Math.max(length - 1, 0));
}
