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

export interface ViewSection<T> {
  readonly key: string;
  readonly title: string;
  readonly rows: readonly T[];
}

/**
 * The sections of `/views` (SPEC-021 §3.5): workspace views, each team's views with the viewer's
 * own teams first (`teams` comes in sidebar order, then the others by name), then the viewer's personal views. Empty sections are left out.
 */
export function viewSections<T extends ViewListRow>(
  rows: readonly T[],
  teams: ReadonlyMap<string, { readonly name: string; readonly mine: boolean }>,
): ViewSection<T>[] {
  const sorted = viewListRows(rows, null);
  const byTeam = [...teams]
    .sort(([, a], [, b]) => Number(b.mine) - Number(a.mine))
    .map(([id, team]) => ({
      key: id,
      title: `${team.name} views`,
      rows: viewListRows(sorted, id),
    }));
  return [
    {
      key: 'workspace',
      title: 'Workspace views',
      rows: sorted.filter((view) => view.scope === 'workspace'),
    },
    ...byTeam,
    {
      key: 'personal',
      title: 'Your views',
      rows: sorted.filter((view) => view.scope === 'personal'),
    },
  ].filter((section) => section.rows.length > 0);
}
