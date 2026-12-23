// The projects and cycles the project and cycle pickers offer (SPEC-034 §7). One reader for the
// anchored popover, the command-menu page and the keys, so they list the same choices.
import { cycleAcceptsIssues, cycleDisplayName } from '@surface/domain';
import { Cycle } from '@surface/domain/model';
import type { ReadonlyPool } from '@surface/sync-client';
import { projectChoices } from '../planning/planning-nav.js';
import type { PlanningChoices } from './issue-pickers.js';

export function readPlanningChoices(pool: ReadonlyPool): PlanningChoices {
  return {
    projects: projectChoices(pool).map((project) => ({
      id: project.id,
      label: project.title,
      keywords: project.keywords.join(' '),
    })),
    cycles: pool
      .all(Cycle)
      .filter((cycle) => cycleAcceptsIssues(cycle.state))
      .sort((a, b) => a.number - b.number)
      .map((cycle) => ({
        teamId: cycle.teamId,
        option: {
          id: cycle.id,
          label: cycleDisplayName(cycle),
          keywords: `${cycle.state} ${String(cycle.number)}`,
        },
      })),
  };
}
