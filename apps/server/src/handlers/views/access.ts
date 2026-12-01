/**
 * What `view.get` and `view.list` read and return (PLAN-021 S4, SPEC-021 §5.2). One rule decides
 * which views an actor sees, in SQL, before any name is looked up, sorted, counted or limited
 * (`viewVisibleSql`): the sync groups, a personal view only for its owner, and for an API key
 * limited to some teams workspace views and those teams' views only, never a personal view.
 */
import { FilterSchema, keyTeamLimit, readViewState, viewUrl, visibleGroups } from '@surface/domain';
import type { Actor, Filter } from '@surface/domain';
import type { ViewSchema } from '@surface/operations';
import { and, arrayOverlaps, eq, inArray, ne, or, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import { customViews, teams, users } from '../../db/schema/index.js';
import type { HandlerContext } from '../../executor/context.js';
import type { ModelRow } from '../../sync/models.js';

export type ViewRow = ModelRow<'CustomView'>;
type ViewOutput = z.input<typeof ViewSchema>;

/**
 * The conditions on top of the sync groups (SPEC-021 §5.2). The system actor has none.
 *
 * - A personal view is the actor's own: its group alone isn't trusted, so a row that somehow held
 *   another user's `user:` group still wouldn't show.
 * - A key limited to some teams (`keyTeamLimit`): no personal view, even its owner's; workspace
 *   views; and team views of its teams. An empty list reaches no team, so only workspace views
 *   (only `null` means every team, SPEC-060 §4.1). Never `teamIds.length`.
 */
export function viewConditions(actor: Actor): SQL | undefined {
  if (actor.kind === 'system') return undefined;
  const own =
    actor.userId === undefined
      ? ne(customViews.scope, 'personal')
      : or(ne(customViews.scope, 'personal'), eq(customViews.ownerId, actor.userId));
  const keyTeams = keyTeamLimit(actor);
  if (keyTeams === null) return own;
  return and(
    own,
    ne(customViews.scope, 'personal'),
    keyTeams.length === 0
      ? eq(customViews.scope, 'workspace')
      : or(eq(customViews.scope, 'workspace'), inArray(customViews.teamId, [...keyTeams])),
  );
}

/** `viewConditions` and the actor's sync groups: every view the actor can see. */
export function viewVisibleSql(actor: Actor): SQL | undefined {
  if (actor.kind === 'system') return undefined;
  return and(
    arrayOverlaps(customViews.syncGroups, [...visibleGroups(actor)]),
    viewConditions(actor),
  );
}

/**
 * A stored filter, or `{or: []}` when it can't be read. Writes validate filters, so only damaged
 * data gets here. The user chose, on 2026-12-01, a filter that matches **no issues** (SPEC-003:
 * an empty `or` is false), so a script that acts on a view's issues can't act on too many. A
 * caller can't tell it from a filter meant to match nothing, and saving it back replaces the
 * damaged one. Exported for tests.
 */
export function readableFilter(stored: unknown): Filter {
  const parsed = FilterSchema.safeParse(stored);
  return parsed.success ? parsed.data : { or: [] };
}

/**
 * `ViewOutput` of each row, in the rows' order. The rows are views the actor can see, so their
 * teams are visible too. `filters` and `display` are what the write checks (SPEC-021 §4.4) let a
 * view store. A stored `filters` that doesn't read as a filter is returned as `{or: []}`, which
 * matches no issues (`readableFilter`); a stored `display` that doesn't read gets the display
 * `readViewState` gives. Neither is an error, so the view still appears in lists, and neither is
 * logged (a filter can hold names and ids). The stored data is not changed.
 */
export async function viewOutputs(
  ctx: Pick<HandlerContext, 'tx' | 'publicUrl'>,
  rows: readonly ViewRow[],
): Promise<ViewOutput[]> {
  if (rows.length === 0) return [];
  const { tx, publicUrl } = ctx;
  if (publicUrl === undefined) throw new Error('View outputs need the executor’s publicUrl');
  const teamIds = [...new Set(rows.flatMap((r) => (r.teamId === null ? [] : [r.teamId])))];
  const userIds = [...new Set(rows.map((r) => r.ownerId))];
  const teamRows =
    teamIds.length === 0
      ? []
      : await tx
          .select({ id: teams.id, key: teams.key, name: teams.name })
          .from(teams)
          .where(inArray(teams.id, teamIds));
  const userRows = await tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inArray(users.id, userIds));
  const teamsById = new Map(teamRows.map((t) => [t.id, t]));
  const owners = new Map(userRows.map((u) => [u.id, u.name]));

  return rows.map((row) => {
    const team = row.teamId === null ? null : (teamsById.get(row.teamId) ?? null);
    const ownerName = owners.get(row.ownerId);
    if ((row.teamId !== null && team === null) || ownerName === undefined) {
      // Foreign keys guarantee both; a miss is a bug, never input.
      throw new Error(`View ${row.id} references a missing team or owner`);
    }
    return {
      id: row.id,
      model: row.model,
      name: row.name,
      description: row.description,
      icon: row.icon,
      color: row.color,
      scope: row.scope,
      team,
      owner: { id: row.ownerId, name: ownerName },
      filters: readableFilter(row.filters),
      display: readViewState(row.display),
      url: viewUrl(publicUrl, row.id, row.name),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  });
}
