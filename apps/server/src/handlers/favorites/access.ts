/**
 * What the favorite handlers read (SPEC-021 §4.5, §5.2; PLAN-021 S6): the owner's rows, and the
 * summary of each target **the actor can see now**. A favorite with no summary is hidden: that
 * one rule decides what `favorite.list` shows and which rows a limited key may touch.
 */
import { keyTeamLimit, viewUrl, visibleGroups, type Actor } from '@surface/domain';
import { favoriteColumns, type FavoriteKey } from '@surface/domain/model';
import type { ParsedInputOf, favoriteAdd } from '@surface/operations';
import { and, arrayOverlaps, asc, eq, inArray, isNull, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import {
  customViews,
  cycles,
  favorites,
  issues,
  labels,
  projects,
  projectTeams,
  teams,
  users,
} from '../../db/schema/index.js';
import type { HandlerContext } from '../../executor/context.js';
import { SurfaceError } from '../../executor/errors.js';
import { refNotFound } from '../../executor/refs/sources.js';
import type { ModelRow } from '../../sync/models.js';
import { issueOutputsWithoutReactions } from '../issues/access.js';
import type { LockTarget } from '../personal/lock-target.js';
import { resolved, teamRef } from '../teams/shared.js';
import { viewConditions } from '../views/access.js';

export type FavoriteRow = ModelRow<'Favorite'>;
type Target = ParsedInputOf<typeof favoriteAdd>['target'];

/** The owner: the user the actor acts for. Only the system actor has none. */
export function favoriteOwner(actor: Actor): string {
  if (actor.userId === undefined) {
    throw new SurfaceError('FORBIDDEN', 'Favorites belong to a user. The system actor has none.');
  }
  return actor.userId;
}

export interface ResolvedFavoriteTarget {
  readonly key: FavoriteKey;
  readonly lock: LockTarget;
  /** The error of an unknown target, for one that is gone or hidden once locked. */
  readonly notFound: () => Error;
}

/** The key, the lock and the unknown-target error of a target the executor resolved. */
export function resolveFavoriteTarget(ctx: HandlerContext, target: Target): ResolvedFavoriteTarget {
  const at = (field: string) => resolved(ctx.refs[`target.${field}`], `target.${field}`);
  if (target.issue !== undefined) {
    const id = at('issue').id;
    const sent = target.issue;
    return {
      key: { target: 'issue', issueId: id },
      lock: { kind: 'issue', id },
      notFound: () => refNotFound('IssueRef', sent, ['target', 'issue']),
    };
  }
  if (target.view !== undefined) {
    const id = at('view').id;
    const sent = target.view;
    return {
      key: { target: 'view', viewId: id },
      lock: { kind: 'view', id },
      notFound: () => refNotFound('ViewRef', sent, ['target', 'view']),
    };
  }
  if (target.teamView !== undefined) {
    const id = teamRef(ctx.refs['target.teamView.team']).id;
    const sent = target.teamView.team;
    return {
      key: { target: 'teamView', teamId: id, tab: target.teamView.tab },
      lock: { kind: 'team', id },
      notFound: () => refNotFound('TeamRef', sent, ['target', 'teamView', 'team']),
    };
  }
  if (target.cycle !== undefined) {
    const id = at('cycle').id;
    const sent = String(target.cycle);
    const team = teamRef(ctx.refs['target.team']);
    return {
      key: { target: 'cycle', cycleId: id },
      lock: { kind: 'cycle', id },
      notFound: () => refNotFound('CycleRef', sent, ['target', 'cycle'], { ...team }),
    };
  }
  if (target.team !== undefined) {
    const id = teamRef(ctx.refs['target.team']).id;
    const sent = target.team;
    return {
      key: { target: 'team', teamId: id },
      lock: { kind: 'team', id },
      notFound: () => refNotFound('TeamRef', sent, ['target', 'team']),
    };
  }
  if (target.label !== undefined) {
    const id = at('label').id;
    const sent = target.label;
    return {
      key: { target: 'label', labelId: id },
      lock: { kind: 'label', id },
      notFound: () => refNotFound('LabelRef', sent, ['target', 'label']),
    };
  }
  if (target.project !== undefined) {
    const id = at('project').id;
    const sent = target.project;
    return {
      key: { target: 'project', projectId: id },
      lock: { kind: 'project', id },
      notFound: () => refNotFound('ProjectRef', sent, ['target', 'project']),
    };
  }
  if (target.user !== undefined) {
    return {
      key: { target: 'user', targetUserId: at('user').id },
      lock: { kind: 'user' },
      notFound: () => new Error('A user is never deleted'),
    };
  }
  throw new Error('A favorite target named nothing');
}

/** The owner's row for a key, if any. */
export async function findFavorite(
  ctx: Pick<HandlerContext, 'tx'>,
  userId: string,
  key: FavoriteKey,
): Promise<FavoriteRow | undefined> {
  const c = favoriteColumns(key);
  const match = (column: AnyPgColumn, value: string | null) =>
    value === null ? isNull(column) : eq(column, value);
  const [row] = await ctx.tx
    .select()
    .from(favorites)
    .where(
      and(
        eq(favorites.userId, userId),
        eq(favorites.target, c.target),
        match(favorites.issueId, c.issueId),
        match(favorites.viewId, c.viewId),
        match(favorites.teamId, c.teamId),
        match(favorites.labelId, c.labelId),
        match(favorites.targetUserId, c.targetUserId),
        match(favorites.tab, c.tab),
        match(favorites.projectId, c.projectId),
        match(favorites.cycleId, c.cycleId),
      ),
    );
  return row;
}

/** All of the owner's rows, in their order: at most 100. */
export async function ownFavorites(
  ctx: Pick<HandlerContext, 'tx'>,
  userId: string,
): Promise<FavoriteRow[]> {
  return ctx.tx
    .select()
    .from(favorites)
    .where(eq(favorites.userId, userId))
    .orderBy(asc(favorites.sortOrder), asc(favorites.id));
}

type Summary = Record<string, unknown>;

/**
 * The summary of every row whose target the actor can see now, by favorite id. Every read filters
 * by the actor's sync groups and, for a key limited to some teams, by its teams, in SQL. An
 * archived or deleted issue is left out too (SPEC-021 §3.7 item 6).
 */
export async function favoriteSummaries(
  ctx: HandlerContext,
  rows: readonly FavoriteRow[],
): Promise<Map<string, Summary>> {
  const out = new Map<string, Summary>();
  if (rows.length === 0) return out;
  const { tx, actor } = ctx;
  const groups = actor.kind === 'system' ? undefined : [...visibleGroups(actor)];
  const limit = keyTeamLimit(actor);
  const seen = (column: AnyPgColumn): SQL | undefined =>
    groups === undefined ? undefined : arrayOverlaps(column, groups);
  const inKey = (column: AnyPgColumn): SQL | undefined =>
    limit === null ? undefined : inArray(column, [...limit]);
  const ids = (pick: (row: FavoriteRow) => string | null): string[] => [
    ...new Set(rows.flatMap((row) => pick(row) ?? [])),
  ];

  const issueIds = ids((r) => r.issueId);
  const issueRows =
    issueIds.length === 0
      ? []
      : await tx
          .select()
          .from(issues)
          .where(
            and(
              inArray(issues.id, issueIds),
              seen(issues.syncGroups),
              inKey(issues.teamId),
              isNull(issues.archivedAt),
              isNull(issues.deletedAt),
            ),
          );
  const issueSummaries = new Map(
    (await issueOutputsWithoutReactions(ctx, issueRows)).map((o) => [o.id, o]),
  );

  const viewIds = ids((r) => r.viewId);
  const viewRows =
    viewIds.length === 0
      ? []
      : await tx
          .select({
            id: customViews.id,
            name: customViews.name,
            icon: customViews.icon,
            color: customViews.color,
            scope: customViews.scope,
          })
          .from(customViews)
          .where(
            and(
              inArray(customViews.id, viewIds),
              seen(customViews.syncGroups),
              viewConditions(actor),
            ),
          );
  const views = new Map(viewRows.map((v) => [v.id, v]));

  const teamIds = ids((r) => r.teamId);
  const teamRows =
    teamIds.length === 0
      ? []
      : await tx
          .select({ id: teams.id, key: teams.key, name: teams.name })
          .from(teams)
          .where(and(inArray(teams.id, teamIds), seen(teams.syncGroups), inKey(teams.id)));
  const teamsById = new Map(teamRows.map((t) => [t.id, t]));

  const labelIds = ids((r) => r.labelId);
  const labelRows =
    labelIds.length === 0
      ? []
      : (
          await tx
            .select()
            .from(labels)
            .where(and(inArray(labels.id, labelIds), seen(labels.syncGroups)))
        ).filter((l) => limit === null || l.teamId === null || limit.includes(l.teamId));
  const parentIds = [...new Set(labelRows.flatMap((l) => l.parentId ?? []))];
  const parents =
    parentIds.length === 0
      ? []
      : await tx
          .select({ id: labels.id, name: labels.name })
          .from(labels)
          .where(and(inArray(labels.id, parentIds), seen(labels.syncGroups)));
  const groupNames = new Map(parents.map((p) => [p.id, p.name]));
  const labelTeamIds = [...new Set(labelRows.flatMap((l) => l.teamId ?? []))];
  const labelTeams =
    labelTeamIds.length === 0
      ? []
      : await tx
          .select({ id: teams.id, key: teams.key })
          .from(teams)
          .where(and(inArray(teams.id, labelTeamIds), seen(teams.syncGroups)));
  const labelTeamsById = new Map(labelTeams.map((t) => [t.id, t]));
  const labelsById = new Map(labelRows.map((l) => [l.id, l]));

  const userIds = ids((r) => r.targetUserId);
  const userRows =
    userIds.length === 0
      ? []
      : await tx
          .select({
            id: users.id,
            name: users.name,
            displayName: users.displayName,
            active: users.active,
          })
          .from(users)
          .where(inArray(users.id, userIds));
  const usersById = new Map(userRows.map((u) => [u.id, u]));

  const projectIds = ids((r) => r.projectId);
  const projectRows =
    projectIds.length === 0
      ? []
      : await tx
          .select({
            id: projects.id,
            name: projects.name,
            icon: projects.icon,
            color: projects.color,
          })
          .from(projects)
          .where(
            and(
              inArray(projects.id, projectIds),
              seen(projects.syncGroups),
              isNull(projects.deletedAt),
              // A key limited to some teams reaches a project through one of them (SPEC-033 §5.4).
              limit === null
                ? undefined
                : inArray(
                    projects.id,
                    tx
                      .select({ id: projectTeams.projectId })
                      .from(projectTeams)
                      .where(inArray(projectTeams.teamId, [...limit])),
                  ),
            ),
          );
  const projectsById = new Map(projectRows.map((p) => [p.id, p]));

  const cycleIds = ids((r) => r.cycleId);
  const cycleRows =
    cycleIds.length === 0
      ? []
      : await tx
          .select({
            id: cycles.id,
            number: cycles.number,
            name: cycles.name,
            teamId: cycles.teamId,
            teamKey: teams.key,
          })
          .from(cycles)
          .innerJoin(teams, eq(teams.id, cycles.teamId))
          .where(and(inArray(cycles.id, cycleIds), seen(cycles.syncGroups), inKey(cycles.teamId)));
  const cyclesById = new Map(cycleRows.map((c) => [c.id, c]));

  for (const row of rows) {
    const team = row.teamId === null ? undefined : teamsById.get(row.teamId);
    switch (row.target) {
      case 'issue': {
        const issue = row.issueId === null ? undefined : issueSummaries.get(row.issueId);
        if (issue) out.set(row.id, { issue });
        break;
      }
      case 'view': {
        const view = row.viewId === null ? undefined : views.get(row.viewId);
        if (view) {
          if (ctx.publicUrl === undefined) throw new Error('View links need the publicUrl');
          out.set(row.id, { view: { ...view, url: viewUrl(ctx.publicUrl, view.id, view.name) } });
        }
        break;
      }
      case 'teamView':
        if (team && row.tab !== null) out.set(row.id, { teamView: { team, tab: row.tab } });
        break;
      case 'team':
        if (team) out.set(row.id, { team });
        break;
      case 'label': {
        const label = row.labelId === null ? undefined : labelsById.get(row.labelId);
        if (label) {
          out.set(row.id, {
            label: {
              id: label.id,
              name: label.name,
              color: label.color,
              group: label.parentId === null ? null : (groupNames.get(label.parentId) ?? null),
              team: label.teamId === null ? null : (labelTeamsById.get(label.teamId) ?? null),
            },
          });
        }
        break;
      }
      case 'user': {
        const user = row.targetUserId === null ? undefined : usersById.get(row.targetUserId);
        if (user) out.set(row.id, { user });
        break;
      }
      case 'project': {
        const project = row.projectId === null ? undefined : projectsById.get(row.projectId);
        if (project) out.set(row.id, { project });
        break;
      }
      case 'cycle': {
        const cycle = row.cycleId === null ? undefined : cyclesById.get(row.cycleId);
        if (cycle) {
          out.set(row.id, {
            cycle: {
              id: cycle.id,
              number: cycle.number,
              name: cycle.name,
              team: { id: cycle.teamId, key: cycle.teamKey },
            },
          });
        }
        break;
      }
    }
  }
  return out;
}
