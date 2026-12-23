// What the planning shortcuts and the command menu need from the replica (SPEC-034 §3, §7, E-4).
import { PROJECT_STATUS_NAMES } from '@surface/domain';
import { Cycle, Team } from '@surface/domain/model';
import type { ReadonlyPool } from '@surface/sync-client';
import { readProjectList } from './project-rows.js';

export const projectPath = (id: string) => `/project/${id}`;

/** The page of the team's active cycle, or `undefined` when cycles are off or none is running. */
export function currentCyclePath(pool: ReadonlyPool, teamKey: string): string | undefined {
  const team = pool.all(Team).find((t) => t.key.toLowerCase() === teamKey.toLowerCase());
  if (team === undefined || !team.cyclesEnabled) return undefined;
  const cycle = pool.all(Cycle).find((c) => c.teamId === team.id && c.state === 'active');
  return cycle === undefined
    ? undefined
    : `/team/${encodeURIComponent(team.key)}/cycles/${String(cycle.number)}`;
}

export interface ProjectChoice {
  readonly id: string;
  readonly title: string;
  readonly keywords: readonly string[];
  readonly path: string;
}

/**
 * Every visible project by name, for "Open project…" (`O` `P`). Two projects with one name show
 * their lead team and status, so they can be told apart (SPEC-034 E-4).
 */
export function projectChoices(pool: ReadonlyPool): ProjectChoice[] {
  const { rows, teamKeys } = readProjectList(pool);
  const counts = new Map<string, number>();
  for (const row of rows) {
    const name = row.name.toLowerCase();
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return rows
    .map((row) => {
      const team = teamKeys[row.leadTeamId] ?? '';
      const shared = (counts.get(row.name.toLowerCase()) ?? 0) > 1;
      const status = PROJECT_STATUS_NAMES[row.status];
      return {
        id: row.id,
        title: shared ? `${row.name} · ${team} · ${status}` : row.name,
        keywords: [team, status],
        path: projectPath(row.id),
      };
    })
    .sort((a, b) => a.title.localeCompare(b.title));
}
