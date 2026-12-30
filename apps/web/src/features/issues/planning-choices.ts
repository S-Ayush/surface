// The projects and cycles the project and cycle pickers offer (SPEC-034 §7). One reader for the
// anchored popover, the command-menu page and the keys, so they list the same choices.
import { currentCycle, cycleAcceptsIssues, cycleDisplayName, nextCycle } from '@surface/domain';
import { Cycle, Project, Team } from '@surface/domain/model';
import type { ReadonlyPool } from '@surface/sync-client';
import { projectChoices } from '../planning/planning-nav.js';
import type { PlanningChoices } from './issue-pickers.js';

export function readPlanningChoices(pool: ReadonlyPool): PlanningChoices {
  const cycles = pool.all(Cycle);
  const when = new Map<string, 'current' | 'next'>();
  for (const teamId of new Set(cycles.map((c) => c.teamId))) {
    const own = cycles
      .filter((c) => c.teamId === teamId)
      .map((c) => ({
        id: c.id,
        number: c.number,
        state: c.state,
        startsAt: Date.parse(c.startsAt),
        endsAt: Date.parse(c.endsAt),
      }));
    const current = currentCycle(own);
    const next = nextCycle(own);
    if (current !== undefined) when.set(current.id, 'current');
    if (next !== undefined) when.set(next.id, 'next');
  }
  return {
    projects: projectChoices(pool).map((project) => {
      const lead = pool.get(Project, project.id)?.leadTeamId;
      const only = lead !== undefined && pool.get(Team, lead)?.private === true ? lead : undefined;
      return {
        id: project.id,
        label: project.title,
        keywords: project.keywords.join(' '),
        ...(only === undefined ? {} : { onlyTeamId: only }),
      };
    }),
    cycles: cycles
      .filter((cycle) => cycleAcceptsIssues(cycle.state))
      .sort((a, b) => a.number - b.number)
      .map((cycle) => ({
        teamId: cycle.teamId,
        ...(when.has(cycle.id) ? { when: when.get(cycle.id) } : {}),
        option: {
          id: cycle.id,
          label: cycleDisplayName(cycle),
          keywords: `${cycle.state} ${String(cycle.number)}`,
        },
      })),
  };
}
