// The names an activity line needs (ADR-0035: history stores ids), read from the replica. It holds
// only what the viewer can see, so a private team's row resolves to nothing (SPEC-030 AC-8).
import { cycleDisplayName, type ActivityNames } from '@surface/domain';
import { Cycle, Issue, Project, ProjectMilestone, Team } from '@surface/domain/model';
import { useCallback, useMemo } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { issueLink } from '../planning/planning-data.js';
import type { HistoryRow } from './activity-model.js';

type Kind = 'issue' | 'cycle' | 'project' | 'milestone' | 'team';

/** Every id an entry's changes point at, at any of the places `activityLines` reads. */
function idsIn(value: unknown, out: Set<string>): void {
  if (typeof value !== 'object' || value === null) return;
  for (const [key, child] of Object.entries(value)) {
    if (key === 'id' && typeof child === 'string') out.add(child);
    else idsIn(child, out);
  }
}

export function useActivityNames(entries: readonly HistoryRow[]): ActivityNames {
  const app = useApp();
  const ids = new Set<string>();
  for (const entry of entries) idsIn(entry.changes, ids);
  const wanted = [...ids].sort().join(' ');
  const found = useObserved(
    useCallback(() => {
      const out: Record<string, string> = {};
      const pool = app.readyStore?.pool;
      if (pool === undefined || wanted === '') return out;
      for (const id of wanted.split(' ')) {
        const issue = issueLink(pool, id);
        if (issue !== undefined) out[`issue ${id}`] = issue.identifier;
        const cycle = pool.get(Cycle, id);
        if (cycle !== undefined) out[`cycle ${id}`] = cycleDisplayName(cycle);
        const project = pool.get(Project, id);
        if (project !== undefined && project.deletedAt === null) {
          out[`project ${id}`] = project.name;
        }
        const milestone = pool.get(ProjectMilestone, id);
        if (milestone !== undefined) out[`milestone ${id}`] = milestone.name;
        const team = pool.get(Team, id);
        if (team !== undefined) out[`team ${id}`] = team.key;
        // A pending issue has no number: `issueLink` answers with the team key alone.
        if (pool.get(Issue, id)?.number === null) delete out[`issue ${id}`];
      }
      return out;
    }, [app, wanted]),
  );
  return useMemo(() => {
    const of = (kind: Kind) => (id: string) => found[`${kind} ${id}`];
    return {
      issue: of('issue'),
      cycle: of('cycle'),
      project: of('project'),
      milestone: of('milestone'),
      team: of('team'),
    };
  }, [found]);
}
