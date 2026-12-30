// The list's groups, read from the replica and kept current as deltas land (SPEC-012 §3.3, §3.9).
// `useObserved` re-runs the read when a MobX observable it touched changes, so a status change
// from another device moves the row without any polling.
import {
  Cycle,
  Issue,
  IssueRelation,
  Label,
  Project,
  ProjectMilestone,
  Team,
  User,
  WorkflowStatus,
} from '@surface/domain/model';
import { cycleDisplayName, issueIdentifier, openBlockerIds, type ViewState } from '@surface/domain';
import type { ReadonlyPool } from '@surface/sync-client';
import { useCallback } from 'react';
import { useCompletedWindowClock } from './completed-window-clock.js';
import { buildViewGroups, isDefaultViewState, readGroupLookups } from './view-groups.js';
import { useApp, useObserved } from '../../app/context.js';
import { fileUrl } from '../files/url.js';
import { cycleWordFacts, issueFilterRow, planningFilterFacts } from '../planning/planning-data.js';
import { applyFilterPasses, passesShowTriage, type FilterPasses } from '../filters/filter-eval.js';
import {
  blockedText,
  buildGroups,
  selectIssues,
  type ListGroup,
  type ListLookups,
  type ListScope,
  type ListVariant,
} from './list-model.js';

export type IssueRows =
  /** The replica isn't ready: the shell shows its progress. */
  | { readonly ready: false }
  | {
      readonly ready: true;
      readonly groups: readonly ListGroup[];
      /** PLAN-021 S13: a filter the page can't read. `groups` is empty; show the error state. */
      readonly filterError?: true;
      /** Issues left out because "Show sub-issues" is off (SPEC-030 §3). */
      readonly hiddenSubIssues?: number;
    };

/** Today as `YYYY-MM-DD` in the viewer's zone. */
export function localToday(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${String(now.getFullYear())}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * Only `active` reads the store. PLAN-015 S4 passes `archived` and `deleted` rows from its own
 * data source straight to `buildGroups`, since the replica holds neither.
 */
export function useIssueRows(
  scope: ListScope,
  variant: Extract<ListVariant, 'active'> = 'active',
  /** PLAN-021 S13: the page's filters. `undefined` leaves the list exactly as in M1. */
  passes?: FilterPasses,
  /** PLAN-020 S14: how the list is grouped and ordered. Absent or the default: the M1 list. */
  viewState?: ViewState,
  /** Narrows the page to one cycle's issues, before the filters (SPEC-032 §3). */
  cycleId?: string,
  /** Adds rows the replica lacks (the Subscribed tab's). Memoize it. */
  source?: (pool: ReadonlyPool) => ReadonlyPool,
) {
  const app = useApp();
  const custom = viewState !== undefined && !isDefaultViewState(viewState) ? viewState : undefined;
  const now = useCompletedWindowClock(custom !== undefined && custom.completedIssues !== 'all');
  const read = useCallback((): IssueRows => {
    const store = app.readyStore;
    if (store === null) return { ready: false };
    const pool = source === undefined ? store.pool : source(store.pool);
    const lookups = readListLookups(pool);
    const all =
      cycleId === undefined
        ? pool.all(Issue)
        : pool.all(Issue).filter((i) => i.cycleId === cycleId);
    // The page's filters run over the replica rows before grouping (SPEC-021 §3.2 item 9). An
    // unreadable filter is an error state, never every issue.
    let kept = all;
    if (passes !== undefined) {
      const statusCategory = new Map(lookups.statuses.map((s) => [s.id, s.category]));
      // Only this page's issues are evaluated: a row is kept or dropped by itself, so narrowing to
      // the team first gives the same rows as `buildGroups` selecting them afterwards (the filter is
      // still resolved once per pass, so an unreadable one is an error whatever the rows).
      const teamIds =
        scope.kind === 'team' ? [scope.teamId] : scope.kind === 'teams' ? scope.teamIds : null;
      const scoped = teamIds === null ? all : all.filter((i) => teamIds.includes(i.teamId));
      const facts = planningFilterFacts(pool);
      const rows = scoped.map((issue) => issueFilterRow(issue, facts));
      const outcome = applyFilterPasses(
        rows,
        passes,
        (id) => statusCategory.get(id),
        cycleWordFacts(pool),
      );
      if (!outcome.ok) return { ready: true, groups: [], filterError: true };
      kept = outcome.rows.map((row) => row.issue);
    }
    const issues = kept.map((i) => ({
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
      projectId: i.projectId,
      cycleId: i.cycleId,
      projectMilestoneId: i.projectMilestoneId,
    }));
    const triage = passesShowTriage(passes, lookups.statuses);
    if (custom === undefined) {
      return { ready: true, groups: buildGroups(scope, variant, issues, lookups, triage) };
    }
    // SPEC-030 §3: with "Show sub-issues" off, an issue whose parent this replica holds is left out.
    const shown = custom.showSubIssues
      ? kept
      : kept.filter((i) => i.parentId === null || pool.get(Issue, i.parentId)?.deletedAt !== null);
    const full = shown.map((i) => ({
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
    }));
    return {
      ready: true,
      hiddenSubIssues:
        selectIssues(scope, variant, kept, lookups.statuses, triage).length -
        selectIssues(scope, variant, shown, lookups.statuses, triage).length,
      groups: buildViewGroups(
        scope,
        full,
        lookups,
        readGroupLookups(pool, scope),
        custom,
        now,
        triage,
      ),
    };
  }, [app, scope, variant, passes, custom, now, cycleId, source]);
  return useObserved(read);
}

/** "1/5" per parent, over the live sub-issues this replica holds (SPEC-030 §5.3). */
function subIssueProgress(
  pool: ReadonlyPool,
): ReadonlyMap<string, { done: number; total: number }> {
  const completed = new Set(
    pool
      .all(WorkflowStatus)
      .filter((status) => status.category === 'completed')
      .map((status) => status.id),
  );
  const progress = new Map<string, { done: number; total: number }>();
  for (const issue of pool.all(Issue)) {
    if (issue.parentId === null || issue.parentId === undefined || issue.deletedAt !== null)
      continue;
    const entry = progress.get(issue.parentId) ?? { done: 0, total: 0 };
    entry.total += 1;
    if (completed.has(issue.statusId)) entry.done += 1;
    progress.set(issue.parentId, entry);
  }
  return progress;
}

/** The icon's text for every blocked issue: the open blockers this replica holds, and a count of the rest. */
function blockedTexts(pool: ReadonlyPool): ReadonlyMap<string, string> {
  const texts = new Map<string, string>();
  for (const [target, sourceIds] of openBlockerIds(pool.all(IssueRelation))) {
    const known = sourceIds.flatMap((id) => {
      const blocker = pool.get(Issue, id);
      const team = blocker === undefined ? undefined : pool.get(Team, blocker.teamId);
      if (blocker === undefined || team === undefined || blocker.number === null) return [];
      return [{ identifier: issueIdentifier(team.key, blocker.number), title: blocker.title }];
    });
    texts.set(target, blockedText(known, sourceIds.length - known.length));
  }
  return texts;
}

/**
 * What a list row reads from the replica besides the issue: statuses, teams, labels and users.
 * The archive page (PLAN-015 S4) reads it too, for rows that come from the server.
 */
export function readListLookups(pool: ReadonlyPool): ListLookups {
  return {
    statuses: pool.all(WorkflowStatus).map((s) => ({
      id: s.id,
      name: s.name,
      category: s.category,
      position: s.position,
      color: s.color,
    })),
    teams: new Map(
      pool.all(Team).map((t) => [
        t.id,
        {
          key: t.key,
          estimate: {
            scale: t.estimateScale,
            extended: t.estimateExtended,
            allowZero: t.estimateAllowZero,
          },
        },
      ]),
    ),
    labels: new Map(pool.all(Label).map((l) => [l.id, { name: l.name, color: l.color }])),
    users: new Map(
      pool.all(User).map((u) => {
        const avatarUrl = fileUrl(u.avatarFileId);
        return [u.id, avatarUrl === undefined ? { name: u.name } : { name: u.name, avatarUrl }];
      }),
    ),
    today: localToday(),
    blocked: blockedTexts(pool),
    subIssues: subIssueProgress(pool),
    planning: {
      // A deleted project reads as none (SPEC-033 §4).
      projects: new Map(
        pool
          .all(Project)
          .filter((project) => project.deletedAt === null)
          .map((project) => [project.id, project.name]),
      ),
      cycles: new Map(pool.all(Cycle).map((cycle) => [cycle.id, cycleDisplayName(cycle)])),
      milestones: new Map(pool.all(ProjectMilestone).map((m) => [m.id, m.name])),
    },
  };
}
