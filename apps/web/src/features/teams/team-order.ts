/**
 * The new order after a team header is dropped on another (SPEC-021 §3.12; PLAN-021 S20): every
 * shown team, with `moved` before or after `target`. Null when the drop changes nothing.
 */
export function teamOrderAfterDrop(
  ids: readonly string[],
  moved: string,
  target: string,
  after: boolean,
): string[] | null {
  if (moved === target || !ids.includes(moved) || !ids.includes(target)) return null;
  const next = ids.filter((id) => id !== moved);
  next.splice(next.indexOf(target) + (after ? 1 : 0), 0, moved);
  return next.every((id, index) => id === ids[index]) ? null : next;
}
