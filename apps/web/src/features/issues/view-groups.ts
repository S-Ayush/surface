// A list on a view state other than the default (SPEC-020 §3.3, §4.1; PLAN-020 S14): groups and
// sub-groups from `groupIssues`, as the same `ListGroup`s the M1 list renders. The default view
// state never comes here: it stays on `buildGroups`, so an M1 list is unchanged.
import {
  DEFAULT_VIEW_STATE,
  cycleDisplayName,
  groupIssues,
  issueIdentifier,
  rowKey,
  startsCollapsed,
  type DisplayGroup,
  type DisplayIssue,
  type GroupLookups,
  type ViewState,
} from '@surface/domain';
import {
  Cycle,
  Issue,
  Label,
  Project,
  Team,
  TeamMembership,
  User,
  WorkflowStatus,
} from '@surface/domain/model';
import type { ReadonlyPool } from '@surface/sync-client';
import {
  selectIssues,
  toRow,
  type ListGroup,
  type ListIssue,
  type ListLookups,
  type ListScope,
} from './list-model.js';

export type ViewListIssue = ListIssue & DisplayIssue;

/** Whether this state is the one M1's list shows. */
export function isDefaultViewState(state: ViewState): boolean {
  return JSON.stringify(state) === JSON.stringify(DEFAULT_VIEW_STATE);
}

export function readGroupLookups(pool: ReadonlyPool, scope: ListScope): GroupLookups {
  const teams = pool
    .all(Team)
    .filter((t) =>
      scope.kind === 'team'
        ? t.id === scope.teamId
        : scope.kind !== 'teams' || scope.teamIds.includes(t.id),
    );
  // Team groups follow the sidebar: a view over several teams lists its ids in that order.
  if (scope.kind === 'teams') {
    teams.sort((a, b) => scope.teamIds.indexOf(a.id) - scope.teamIds.indexOf(b.id));
  }
  return {
    teamView: scope.kind === 'team',
    statuses: pool.all(WorkflowStatus).map((s) => ({
      id: s.id,
      teamId: s.teamId,
      name: s.name,
      category: s.category,
      position: s.position,
    })),
    labels: pool.all(Label).map((l) => ({
      id: l.id,
      name: l.name,
      teamId: l.teamId,
      parentId: l.parentId,
      isGroup: l.isGroup,
      exclusive: l.exclusive,
      archivedAt: l.archivedAt,
    })),
    users: pool.all(User).map((u) => ({
      id: u.id,
      displayName: u.displayName,
      active: u.active,
    })),
    memberships: pool.all(TeamMembership).map((m) => ({ teamId: m.teamId, userId: m.userId })),
    teams: teams.map((t) => ({ id: t.id, key: t.key, name: t.name })),
    // A deleted project reads as No project everywhere (SPEC-033 §4). A project sits in the group
    // of its lead team, so Show empty groups lists a team's page the projects it leads.
    projects: pool
      .all(Project)
      .filter((project) => project.deletedAt === null)
      .map((project) => ({ id: project.id, name: project.name, teamId: project.leadTeamId })),
    // Across teams "Cycle 3" is ambiguous, so a view over several teams names the team too.
    cycles: pool.all(Cycle).map((cycle) => ({
      id: cycle.id,
      teamId: cycle.teamId,
      number: cycle.number,
      state: cycle.state,
      name:
        scope.kind === 'team'
          ? cycleDisplayName(cycle)
          : `${pool.get(Team, cycle.teamId)?.key ?? ''} ${cycleDisplayName(cycle)}`.trim(),
    })),
    parents: parentLookups(pool),
  };
}

/**
 * The live issues that have a live sub-issue, as columns for "Group by Parent issue". A parent
 * that is deleted or has no number yet is left out, so its sub-issues read as No parent issue.
 */
function parentLookups(pool: ReadonlyPool): GroupLookups['parents'] {
  const issues = pool.all(Issue).filter((issue) => issue.deletedAt === null);
  const parentIds = new Set(
    issues.flatMap((issue) => (issue.parentId === null ? [] : [issue.parentId])),
  );
  return issues.flatMap((issue) => {
    if (!parentIds.has(issue.id) || issue.number === null) return [];
    const team = pool.get(Team, issue.teamId);
    if (team === undefined) return [];
    return [
      {
        id: issue.id,
        teamId: issue.teamId,
        number: issue.number,
        name: `${issueIdentifier(team.key, issue.number)} ${issue.title}`,
      },
    ];
  });
}

export function buildViewGroups(
  scope: ListScope,
  issues: readonly ViewListIssue[],
  lookups: ListLookups,
  groupLookups: GroupLookups,
  state: ViewState,
  now: number,
  showTriage?: boolean,
): ListGroup[] {
  const statusById = new Map(lookups.statuses.map((status) => [status.id, status]));
  const selected = selectIssues(scope, 'active', issues, lookups.statuses, showTriage);

  const toListGroup = (group: DisplayGroup<ViewListIssue>): ListGroup | undefined => {
    const subGroups = group.subGroups?.flatMap((sub) => toListGroup(sub) ?? []);
    const rows: ListGroup['rows'][number][] = [];
    const rowKeys: string[] = [];
    if (subGroups === undefined) {
      for (const { issue } of group.rows) {
        const row = toRow(issue, 'active', lookups, statusById);
        if (row === undefined) continue;
        rows.push(row);
        rowKeys.push(rowKey(group.path, issue.id));
      }
    }
    const { ref } = group;
    const status =
      ref.type === 'status' || ref.type === 'namedStatus'
        ? statusById.get(ref.status.id)
        : undefined;
    const category = status?.category ?? (ref.type === 'statusType' ? ref.category : undefined);
    return {
      key: group.path,
      dropKey: group.key,
      name: group.name,
      category: category ?? 'unstarted',
      color: status?.color ?? 'gray',
      add: {
        teamId: scope.kind === 'team' ? scope.teamId : null,
        statusId: status?.id ?? '',
        statusName: status?.name ?? '',
        assignToMe: scope.kind === 'assigned',
      },
      rows,
      rowKeys,
      count: group.count,
      estimateSum: group.estimateSum,
      startsCollapsed: category !== undefined && startsCollapsed(category),
      // Only a status group has an icon and a `+` today; the board slices add the others.
      ...(category === undefined ? { plain: true as const } : {}),
      ...(status === undefined ? { noAdd: true as const } : {}),
      ...(subGroups === undefined ? {} : { subGroups }),
    };
  };

  return groupIssues(selected, state, groupLookups, now).flatMap(
    (group) => toListGroup(group) ?? [],
  );
}
