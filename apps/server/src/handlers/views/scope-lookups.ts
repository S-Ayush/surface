/**
 * The server's `ViewScopeLookups` (SPEC-021 §4.4; PLAN-021 S7a, reused by S5 and S8): loads, for a
 * list of references, exactly what S2's `viewScopeProblems` and `viewScopeReferences` will ask
 * about, limited to what the actor can see **and, for an API key, to the key's teams**. It knows
 * nothing about any operation: callers pass the references, the actor (the executor's `viewer`:
 * a key's private-team groups are already dropped) and the operation's transaction.
 *
 * What the lookups answer (the preload note of `viewScopeReferences`):
 * - a team id: the team; a status or label id: the row and its team (`null`: a workspace label);
 * - a user id: the user, deactivated ones too (§4.4 item 3);
 * - a project id (its lead team; a deleted project is absent), a cycle id (its team), a milestone
 *   id (the lead team of its project) or an issue id (its team);
 * - a status name with its category, or a label name: every visible match with its team.
 * Everything else is answered "absent", exactly like a row that doesn't exist: this file never
 * reports why something is missing, so a hidden row and an unknown one can't differ.
 *
 * Cost: at most nine statements however many references there are, and every list of ids or names
 * is **one** array parameter (`= ANY($n::uuid[])`), so the filter limits (132 conditions of 500
 * values = 66,000 ids) stay far under Postgres's 65,535 bind parameters: a statement binds at
 * most four parameters. Reads take no lock.
 */
import {
  keyTeamLimit,
  visibleGroups,
  type Actor,
  type ScopeTeam,
  type StatusCategory,
  type ViewScopeLookups,
  type ViewScopeRef,
} from '@surface/domain';
import { and, arrayOverlaps, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import {
  cycles,
  issues,
  labels,
  projectMilestones,
  projects,
  teams,
  users,
  workflowStatuses,
} from '../../db/schema/index.js';
import type { HandlerContext } from '../../executor/context.js';

type Tx = HandlerContext['tx'];

/** `column = ANY($n::<type>[])`: the whole list is one bind parameter. */
function anyOf(column: PgColumn | SQL, values: readonly string[], type: 'uuid' | 'text'): SQL {
  return sql`${column} = ANY(${sql.param([...values])}::${sql.raw(type)}[])`;
}

/** The ids and names a list of references needs answered, deduplicated. */
interface Wanted {
  readonly teamIds: Set<string>;
  readonly statusIds: Set<string>;
  readonly labelIds: Set<string>;
  readonly userIds: Set<string>;
  readonly projectIds: Set<string>;
  readonly cycleIds: Set<string>;
  readonly milestoneIds: Set<string>;
  readonly issueIds: Set<string>;
  readonly statusNames: Set<string>;
  readonly labelNames: Set<string>;
  /** `category` and exact name, for the final match. */
  readonly statusPairs: Set<string>;
}

const pairKey = (category: string, name: string): string => JSON.stringify([category, name]);

function wantedOf(refs: readonly ViewScopeRef[]): Wanted {
  const wanted: Wanted = {
    teamIds: new Set(),
    statusIds: new Set(),
    labelIds: new Set(),
    userIds: new Set(),
    projectIds: new Set(),
    cycleIds: new Set(),
    milestoneIds: new Set(),
    issueIds: new Set(),
    statusNames: new Set(),
    labelNames: new Set(),
    statusPairs: new Set(),
  };
  for (const ref of refs) {
    switch (ref.kind) {
      case 'team':
        wanted.teamIds.add(ref.id);
        break;
      case 'status':
        wanted.statusIds.add(ref.id);
        break;
      case 'label':
        wanted.labelIds.add(ref.id);
        break;
      case 'user':
        wanted.userIds.add(ref.id);
        break;
      case 'project':
        wanted.projectIds.add(ref.id);
        break;
      case 'cycle':
        wanted.cycleIds.add(ref.id);
        break;
      case 'milestone':
        wanted.milestoneIds.add(ref.id);
        break;
      case 'issue':
        wanted.issueIds.add(ref.id);
        break;
      case 'statusName':
        wanted.statusNames.add(ref.name);
        wanted.statusPairs.add(pairKey(ref.category, ref.name));
        break;
      case 'labelName':
        wanted.labelNames.add(ref.name);
        break;
      case 'unknown':
        break;
    }
  }
  return wanted;
}

/**
 * Loads the lookups for `refs` as `actor` sees them. `actor` must be the executor's narrowed
 * viewer; the key's team limit is applied here again, in SQL, because a public team outside the
 * limit is still in the `workspace` group.
 */
export async function loadScopeLookups(
  tx: Tx,
  actor: Actor,
  refs: readonly ViewScopeRef[],
): Promise<ViewScopeLookups> {
  const wanted = wantedOf(refs);
  const groups = actor.kind === 'system' ? undefined : [...visibleGroups(actor)];
  const keyTeams = keyTeamLimit(actor);
  const seen = (column: PgColumn): SQL | undefined =>
    groups === undefined ? undefined : arrayOverlaps(column, groups);

  // Labels: by id and by exact name in one statement. A workspace label has no team and is
  // visible to a limited key; a team label needs its team in the key's list.
  const labelRows =
    wanted.labelIds.size === 0 && wanted.labelNames.size === 0
      ? []
      : await tx
          .select({ id: labels.id, teamId: labels.teamId, name: labels.name })
          .from(labels)
          .where(
            and(
              or(
                wanted.labelIds.size === 0
                  ? undefined
                  : anyOf(labels.id, [...wanted.labelIds], 'uuid'),
                wanted.labelNames.size === 0
                  ? undefined
                  : anyOf(labels.name, [...wanted.labelNames], 'text'),
              ),
              seen(labels.syncGroups),
              keyTeams === null
                ? undefined
                : or(sql`${labels.teamId} IS NULL`, anyOf(labels.teamId, keyTeams, 'uuid')),
            ),
          );

  const statusRows =
    wanted.statusIds.size === 0 && wanted.statusNames.size === 0
      ? []
      : await tx
          .select({
            id: workflowStatuses.id,
            teamId: workflowStatuses.teamId,
            name: workflowStatuses.name,
            category: workflowStatuses.category,
          })
          .from(workflowStatuses)
          .where(
            and(
              or(
                wanted.statusIds.size === 0
                  ? undefined
                  : anyOf(workflowStatuses.id, [...wanted.statusIds], 'uuid'),
                wanted.statusNames.size === 0
                  ? undefined
                  : anyOf(workflowStatuses.name, [...wanted.statusNames], 'text'),
              ),
              seen(workflowStatuses.syncGroups),
              keyTeams === null ? undefined : anyOf(workflowStatuses.teamId, keyTeams, 'uuid'),
            ),
          );

  const userRows =
    wanted.userIds.size === 0
      ? []
      : await tx
          .select({ id: users.id })
          .from(users)
          // No group condition: every user is in `workspace`, a deactivated one included (§4.4
          // item 3), and a key limited to some teams reads users too (permissions §3.5).
          .where(anyOf(users.id, [...wanted.userIds], 'uuid'));

  // A project is as visible as its lead team, a cycle as its team (their `syncGroups` say so); a
  // limited key needs that team in its list.
  const projectRows =
    wanted.projectIds.size === 0
      ? []
      : await tx
          .select({ id: projects.id, teamId: projects.leadTeamId })
          .from(projects)
          .where(
            and(
              anyOf(projects.id, [...wanted.projectIds], 'uuid'),
              isNull(projects.deletedAt),
              seen(projects.syncGroups),
              keyTeams === null ? undefined : anyOf(projects.leadTeamId, keyTeams, 'uuid'),
            ),
          );

  const cycleRows =
    wanted.cycleIds.size === 0
      ? []
      : await tx
          .select({ id: cycles.id, teamId: cycles.teamId })
          .from(cycles)
          .where(
            and(
              anyOf(cycles.id, [...wanted.cycleIds], 'uuid'),
              seen(cycles.syncGroups),
              keyTeams === null ? undefined : anyOf(cycles.teamId, keyTeams, 'uuid'),
            ),
          );

  // A milestone is as visible as its project, which is as visible as its lead team.
  const milestoneRows =
    wanted.milestoneIds.size === 0
      ? []
      : await tx
          .select({ id: projectMilestones.id, teamId: projects.leadTeamId })
          .from(projectMilestones)
          .innerJoin(projects, sql`${projects.id} = ${projectMilestones.projectId}`)
          .where(
            and(
              anyOf(projectMilestones.id, [...wanted.milestoneIds], 'uuid'),
              isNull(projects.deletedAt),
              seen(projectMilestones.syncGroups),
              seen(projects.syncGroups),
              keyTeams === null ? undefined : anyOf(projects.leadTeamId, keyTeams, 'uuid'),
            ),
          );

  // An issue is visible through its own sync groups, so a private team's issue is absent here.
  const issueRows =
    wanted.issueIds.size === 0
      ? []
      : await tx
          .select({ id: issues.id, teamId: issues.teamId })
          .from(issues)
          .where(
            and(
              anyOf(issues.id, [...wanted.issueIds], 'uuid'),
              seen(issues.syncGroups),
              keyTeams === null ? undefined : anyOf(issues.teamId, keyTeams, 'uuid'),
            ),
          );

  // Teams: the ones named, and the teams of every row and name match found above.
  const teamIds = new Set(wanted.teamIds);
  for (const row of labelRows) if (row.teamId !== null) teamIds.add(row.teamId);
  for (const row of statusRows) teamIds.add(row.teamId);
  for (const row of projectRows) teamIds.add(row.teamId);
  for (const row of cycleRows) teamIds.add(row.teamId);
  for (const row of milestoneRows) teamIds.add(row.teamId);
  for (const row of issueRows) teamIds.add(row.teamId);
  const teamRows =
    teamIds.size === 0
      ? []
      : await tx
          .select({ id: teams.id, key: teams.key, name: teams.name, private: teams.private })
          .from(teams)
          .where(
            and(
              anyOf(teams.id, [...teamIds], 'uuid'),
              seen(teams.syncGroups),
              keyTeams === null ? undefined : anyOf(teams.id, keyTeams, 'uuid'),
            ),
          );

  const teamById = new Map<string, ScopeTeam>(
    teamRows.map((t) => [
      t.id.toLowerCase(),
      { id: t.id, key: t.key, name: t.name, private: t.private },
    ]),
  );
  const labelById = new Map(labelRows.map((r) => [r.id.toLowerCase(), { teamId: r.teamId }]));
  const statusById = new Map(statusRows.map((r) => [r.id.toLowerCase(), { teamId: r.teamId }]));
  const userIds = new Set(userRows.map((r) => r.id.toLowerCase()));
  const projectById = new Map(projectRows.map((r) => [r.id.toLowerCase(), { teamId: r.teamId }]));
  const cycleById = new Map(cycleRows.map((r) => [r.id.toLowerCase(), { teamId: r.teamId }]));
  const issueById = new Map(issueRows.map((r) => [r.id.toLowerCase(), { teamId: r.teamId }]));
  const milestoneById = new Map(
    milestoneRows.map((r) => [r.id.toLowerCase(), { teamId: r.teamId }]),
  );

  const statusTeams = new Map<string, string[]>();
  for (const row of statusRows) {
    if (!wanted.statusPairs.has(pairKey(row.category, row.name))) continue;
    const key = pairKey(row.category, row.name);
    statusTeams.set(key, [...(statusTeams.get(key) ?? []), row.teamId]);
  }
  const labelTeams = new Map<string, (string | null)[]>();
  for (const row of labelRows) {
    if (!wanted.labelNames.has(row.name)) continue;
    labelTeams.set(row.name, [...(labelTeams.get(row.name) ?? []), row.teamId]);
  }

  return {
    team: (id) => teamById.get(id.toLowerCase()),
    status: (id) => statusById.get(id.toLowerCase()),
    label: (id) => labelById.get(id.toLowerCase()),
    user: (id) => userIds.has(id.toLowerCase()),
    project: (id) => projectById.get(id.toLowerCase()),
    cycle: (id) => cycleById.get(id.toLowerCase()),
    milestone: (id) => milestoneById.get(id.toLowerCase()),
    issue: (id) => issueById.get(id.toLowerCase()),
    statusNameTeams: (category: StatusCategory, name: string) =>
      statusTeams.get(pairKey(category, name)) ?? [],
    labelNameTeams: (name: string) => labelTeams.get(name) ?? [],
  };
}
