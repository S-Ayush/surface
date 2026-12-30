// The board's groups, read from the replica like the list's (PLAN-020 S18): the same scope, the
// same filter passes and the same `groupIssues`, with each issue's row for its card.
import { groupIssues, type ViewState } from '@surface/domain';
import { Issue } from '@surface/domain/model';
import type { ReadonlyPool } from '@surface/sync-client';
import { useCallback } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { cycleWordFacts, issueFilterRow, planningFilterFacts } from '../planning/planning-data.js';
import { applyFilterPasses, passesShowTriage, type FilterPasses } from '../filters/filter-eval.js';
import { useCompletedWindowClock } from '../issues/completed-window-clock.js';
import {
  formatCreated,
  selectIssues,
  toRow,
  type ListRow,
  type ListScope,
  type ListStatus,
} from '../issues/list-model.js';
import { readListLookups } from '../issues/useIssueRows.js';
import { readGroupLookups } from '../issues/view-groups.js';
import { buildBoard, type BoardModel } from './board-model.js';

export interface BoardCardRow extends ListRow {
  readonly updatedLabel: string;
}

type IssueWithCard = Parameters<typeof groupIssues>[0][number] & { readonly card: BoardCardRow };

export interface BoardRows {
  readonly board: BoardModel<IssueWithCard>;
  readonly statuses: ReadonlyMap<string, ListStatus>;
  /** Every group, hidden columns included: what a drop onto a hidden column reads. */
  readonly groups: ReturnType<typeof groupIssues<IssueWithCard>>;
}

export function useBoardRows(
  scope: ListScope,
  passes: FilterPasses | undefined,
  state: ViewState,
  source?: (pool: ReadonlyPool) => ReadonlyPool,
): BoardRows | null {
  const app = useApp();
  const now = useCompletedWindowClock(state.completedIssues !== 'all');
  const read = useCallback((): BoardRows | null => {
    const store = app.readyStore;
    if (store === null) return null;
    const pool = source === undefined ? store.pool : source(store.pool);
    const lookups = readListLookups(pool);
    const statuses = new Map(lookups.statuses.map((status) => [status.id, status]));
    let kept = pool.all(Issue);
    if (scope.kind === 'team') kept = kept.filter((issue) => issue.teamId === scope.teamId);
    if (scope.kind === 'teams') kept = kept.filter((i) => scope.teamIds.includes(i.teamId));
    if (passes !== undefined) {
      // The same rows the list filters, with `blocked`, `parent` and the planning facts.
      const facts = planningFilterFacts(pool);
      const outcome = applyFilterPasses(
        kept.map((issue) => issueFilterRow(issue, facts)),
        passes,
        (id) => statuses.get(id)?.category,
        cycleWordFacts(pool),
      );
      if (!outcome.ok) return null;
      kept = outcome.rows.map((row) => row.issue);
    }
    // SPEC-030 §3: with "Show sub-issues" off, the board leaves them out as the list does.
    const shown = state.showSubIssues
      ? kept
      : kept.filter((i) => i.parentId === null || pool.get(Issue, i.parentId)?.deletedAt !== null);
    const issues = shown.flatMap((i) => {
      const fields = {
        id: i.id,
        teamId: i.teamId,
        number: i.number,
        title: i.title,
        statusId: i.statusId,
        priority: i.priority,
        assigneeId: i.assigneeId,
        creatorId: i.creatorId,
        labelIds: i.labelIds,
        estimate: i.estimate,
        dueDate: i.dueDate,
        archivedAt: i.archivedAt,
        deletedAt: i.deletedAt,
        createdAt: i.createdAt,
        updatedAt: i.updatedAt,
        sortOrder: i.sortOrder,
        completedAt: i.completedAt,
        canceledAt: i.canceledAt,
        projectId: i.projectId,
        cycleId: i.cycleId,
        projectMilestoneId: i.projectMilestoneId,
        parentId: i.parentId,
      };
      const row = toRow(fields, 'active', lookups, statuses);
      if (row === undefined) return [];
      return [
        {
          ...fields,
          card: { ...row, updatedLabel: formatCreated(i.updatedAt, lookups.today) },
        },
      ];
    });
    const triage = passesShowTriage(passes, lookups.statuses);
    const selected = selectIssues(scope, 'active', issues, lookups.statuses, triage);
    const groups = groupIssues(selected, state, readGroupLookups(pool, scope), now);
    const key =
      typeof state.grouping === 'string'
        ? state.grouping
        : `labelGroup:${state.grouping.labelGroup}`;
    return { board: buildBoard(groups, state.hiddenColumns[key] ?? []), statuses, groups };
  }, [app, scope, passes, state, now, source]);
  return useObserved(read);
}
