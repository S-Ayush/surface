// The project's Issues tab rows: the page's filters over the replica, then each team's issues
// grouped as that team's list would group them.
import type { ViewState } from '@surface/domain';
import { Issue, WorkflowStatus } from '@surface/domain/model';
import { useCallback } from 'react';
import { useApp, useObserved } from '../../../app/context.js';
import {
  applyFilterPasses,
  passesShowTriage,
  type FilterPasses,
} from '../../filters/filter-eval.js';
import { useCompletedWindowClock } from '../../issues/completed-window-clock.js';
import { buildGroups, type ListGroup } from '../../issues/list-model.js';
import { readListLookups } from '../../issues/useIssueRows.js';
import { buildViewGroups, isDefaultViewState, readGroupLookups } from '../../issues/view-groups.js';
import { cycleWordFacts, issueFilterRow, planningFilterFacts } from '../planning-data.js';

export function useProjectRows(
  projectId: string,
  passes: FilterPasses | undefined,
  state: ViewState,
): { readonly groups: readonly ListGroup[]; readonly filtered: boolean } {
  const app = useApp();
  const custom = isDefaultViewState(state) ? undefined : state;
  const now = useCompletedWindowClock(custom !== undefined && custom.completedIssues !== 'all');
  return useObserved(
    useCallback(() => {
      const store = app.readyStore;
      if (store === null) return { groups: [], filtered: false };
      const { pool } = store;
      const lookups = readListLookups(pool);
      let issues = pool.all(Issue).filter((issue) => issue.projectId === projectId);
      if (passes !== undefined) {
        const facts = planningFilterFacts(pool);
        const categories = new Map(pool.all(WorkflowStatus).map((s) => [s.id, s.category]));
        const outcome = applyFilterPasses(
          issues.map((issue) => issueFilterRow(issue, facts)),
          passes,
          (id) => categories.get(id),
          cycleWordFacts(pool),
        );
        issues = outcome.ok ? outcome.rows.map((row) => row.issue) : [];
      }
      if (custom !== undefined && !custom.showSubIssues) {
        issues = issues.filter(
          (i) => i.parentId === null || pool.get(Issue, i.parentId)?.deletedAt !== null,
        );
      }
      const triage = passesShowTriage(passes, lookups.statuses);
      const teams = [...new Set(issues.map((issue) => issue.teamId))].sort();
      const groups = teams.flatMap((teamId) => {
        const scope = { kind: 'team', teamId } as const;
        const built =
          custom === undefined
            ? buildGroups(scope, 'active', issues, lookups, triage)
            : buildViewGroups(
                scope,
                issues,
                lookups,
                readGroupLookups(pool, scope),
                custom,
                now,
                triage,
              );
        return teams.length === 1
          ? built
          : built.map((group) => ({ ...group, key: `${teamId}:${group.key}` }));
      });
      return { groups, filtered: passes !== undefined };
    }, [app, projectId, passes, custom, now]),
  );
}
