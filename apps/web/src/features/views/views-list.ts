/** The rows of the Views pages (SPEC-021 §3.4; PLAN-021 S18): sorted by name, then id. */
export interface ViewListRow {
  readonly id: string;
  readonly name: string;
  readonly icon: string | null;
  readonly color: string | null;
  readonly scope: 'workspace' | 'team' | 'personal';
  readonly teamId: string | null;
}

/** All of them without a team, that team's views with one. */
export function viewListRows<T extends ViewListRow>(
  views: readonly T[],
  teamId: string | null,
): T[] {
  return views
    .filter((view) => teamId === null || (view.scope === 'team' && view.teamId === teamId))
    .sort((a, b) => a.name.localeCompare(b.name, 'en') || (a.id < b.id ? -1 : 1));
}
