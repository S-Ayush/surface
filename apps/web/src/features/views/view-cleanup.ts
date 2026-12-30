// Stale values are dropped before a view is saved (SPEC-021 §4.4 items 4 and 6). Called only with
// a ready replica and only when a change is about to be sent. The replica holds only what the user
// may see, so a private team's value and an unknown one are dropped the same way.
import {
  dropUnresolvable,
  viewScopeProblems,
  type Filter,
  type ViewScopeLookups,
  type ViewState,
} from '@surface/domain';
import {
  Cycle,
  Issue,
  Label,
  Project,
  ProjectMilestone,
  Team,
  User,
  WorkflowStatus,
} from '@surface/domain/model';
import type { ReadonlyPool } from '@surface/sync-client';

// Issues are the one value the replica holds only in part (another team's, archived and deleted
// ones are missing), so an issue it lacks is left alone and the server judges it. Everything else
// a filter names is loaded whole.
const UNHELD = 'unheld';

export function replicaScopeLookups(pool: ReadonlyPool): ViewScopeLookups {
  const projectTeam = (id: string) => {
    const project = pool.get(Project, id);
    return project === undefined || project.deletedAt !== null || project.leadTeamId === null
      ? undefined
      : { teamId: project.leadTeamId };
  };
  return {
    team: (id) => {
      if (id === UNHELD) return { id, key: '', name: '', private: false };
      const team = pool.get(Team, id);
      return team === undefined
        ? undefined
        : { id: team.id, key: team.key, name: team.name, private: team.private };
    },
    status: (id) => pool.get(WorkflowStatus, id),
    label: (id) => pool.get(Label, id),
    user: (id) => pool.get(User, id) !== undefined,
    project: projectTeam,
    cycle: (id) => pool.get(Cycle, id),
    milestone: (id) => {
      const milestone = pool.get(ProjectMilestone, id);
      return milestone === undefined ? undefined : projectTeam(milestone.projectId);
    },
    issue: (id) => pool.get(Issue, id) ?? { teamId: UNHELD },
    statusNameTeams: (category, name) =>
      pool
        .all(WorkflowStatus)
        .filter((s) => s.category === category && s.name === name)
        .map((s) => s.teamId),
    labelNameTeams: (name) =>
      pool
        .all(Label)
        .filter((l) => l.name === name)
        .map((l) => l.teamId),
  };
}

export interface CleanedFilter {
  readonly filter: Filter;
  /** What to tell the user about removed values. */
  readonly note: string | undefined;
  /** A condition was left with no value: nothing is sent until the user fixes it. */
  readonly blocked: boolean;
}

export const EMPTY_CONDITION_MESSAGE =
  'A filter names only things that no longer exist. Remove it, then save again.';

export function cleanForSave(pool: ReadonlyPool, filter: Filter): CleanedFilter {
  const dropped = dropUnresolvable(filter, null, replicaScopeLookups(pool));
  return {
    filter: dropped.filters ?? filter,
    note: dropped.note,
    blocked: dropped.emptyConditions.length > 0,
  };
}

/** What the server would refuse for a view of this scope, if anything (§4.4). */
export function scopeProblem(
  pool: ReadonlyPool,
  filter: Filter,
  display: ViewState | null,
  scope: string,
): string | undefined {
  const [first] = viewScopeProblems(
    filter,
    display,
    scope === 'workspace' || scope === 'personal'
      ? { kind: scope }
      : { kind: 'team', teamId: scope },
    replicaScopeLookups(pool),
  );
  return first?.message;
}
