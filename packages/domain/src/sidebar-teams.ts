/**
 * The teams in the user's sidebar order (SPEC-021 §3.12, §4.7): the saved order first, then the
 * teams not in it by name. Ids in the order that aren't in `teams` are skipped (a team the user
 * left stays in the saved array until the next drag), and a repeated id counts once. Ids compare
 * without case. The sidebar, `Ctrl+Shift+1…9` and SPEC-020's Team grouping all call this.
 */
export function sidebarTeams<T extends { readonly id: string; readonly name: string }>(
  teams: readonly T[],
  teamOrder: unknown,
): T[] {
  const byId = new Map<string, T>();
  for (const team of teams) {
    const id = team.id.toLowerCase();
    if (!byId.has(id)) byId.set(id, team);
  }
  const result: T[] = [];
  const placed = new Set<string>();
  if (Array.isArray(teamOrder)) {
    for (const raw of teamOrder as unknown[]) {
      if (typeof raw !== 'string') continue;
      const id = raw.toLowerCase();
      const team = byId.get(id);
      if (team === undefined || placed.has(id)) continue;
      placed.add(id);
      result.push(team);
    }
  }
  const rest = [...byId.entries()]
    .filter(([id]) => !placed.has(id))
    .map(([, team]) => team)
    .sort(compareByName);
  return [...result, ...rest];
}

function compareByName(
  a: { readonly id: string; readonly name: string },
  b: { readonly id: string; readonly name: string },
): number {
  const x = a.name.toLowerCase();
  const y = b.name.toLowerCase();
  if (x !== y) return x < y ? -1 : 1;
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
