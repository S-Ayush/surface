// `milestone.update`'s `after` for a move (SPEC-033 §6): the milestone it lands behind.

/** The `after` that puts `id` at index `to`; undefined when nothing would move. */
export function afterFor(
  ids: readonly string[],
  id: string,
  to: number,
): string | null | undefined {
  const from = ids.indexOf(id);
  if (from === -1 || to < 0 || to >= ids.length || to === from) return undefined;
  const rest = ids.filter((other) => other !== id);
  return to === 0 ? null : (rest[to - 1] ?? null);
}
