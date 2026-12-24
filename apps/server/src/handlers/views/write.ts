/**
 * What `view.create` and `view.update` share (SPEC-021 §3.4, §4.4; PLAN-021 S7a): the scope check
 * of a view's settings, the team locks, and the fixed errors. Writes go through `ctx.repo` in the
 * handlers; nothing here writes.
 *
 * Error order, which decides what a caller can learn: a reference that isn't visible is
 * `NOT_FOUND` (the executor, step 7), then permission (`FORBIDDEN`, step 8), then here: the shape
 * of the filter (`INVALID_INPUT`, never naming a value), item 1 (`NOT_FOUND`, the same answer for
 * a hidden and a missing row), item 2 (`INVALID_INPUT`, naming only a team the actor sees).
 */
import {
  FilterError,
  ISSUE_FILTER_FIELDS,
  keyTeamLimit,
  PROJECT_FILTER_FIELDS,
  ProjectViewStateSchema,
  projectViewScopeProblems,
  projectViewScopeReferences,
  expandCycleWords,
  resolveFilter,
  viewScopeProblems,
  viewScopeReferences,
  ViewStateSchema,
  type Filter,
  type ViewScope,
  type ViewState,
} from '@surface/domain';
import type { ViewModel } from '@surface/domain/model';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { teamMemberships, teams } from '../../db/schema/index.js';
import type { HandlerContext } from '../../executor/context.js';
import { SurfaceError } from '../../executor/errors.js';
import { loadScopeLookups } from './scope-lookups.js';

/** SPEC-021 §3.4 item 6. Wording: see the plan's "As built" for the SPEC-060 template note. */
export const KEY_HIDDEN_SETTINGS_MESSAGE =
  "This view's filters and display mention teams, statuses, labels or users this API key can't see, so it can't replace or move them. Change the name, description, icon or color, or use a key for all teams.";

/** A stored filter that can't be read, when a scope change would have to check it. */
export const STORED_SETTINGS_UNREADABLE_MESSAGE =
  "This view's saved filters can't be read, so they can't be moved to another scope. Send new filters and display in the same call.";

export const VIEW_CHANGED_MESSAGE = 'This view changed at the same time. Try again.';

/** The one `INVALID_INPUT` for a filter that doesn't fit the issue model. Names no value. */
function filterInvalid(error: FilterError): SurfaceError {
  return new SurfaceError('INVALID_INPUT', error.message, {
    issues: [{ path: ['filters', ...error.path.map(String)], message: error.message }],
  });
}

/** The display options don't fit the view's model (SPEC-034 §4): `model` never changes. */
export const DISPLAY_MODEL_MESSAGE =
  'These display options belong to another kind of view. Use the default options, or the ones of this view’s own kind.';

/**
 * Checks that `display` is a valid display of the model (the operation accepted either shape).
 * Returns it as an issue view's `ViewState`, or null for a project view, whose display names no
 * ids and so has nothing for the scope check.
 */
export function checkDisplayFitsModel(display: unknown, model: ViewModel): ViewState | null {
  if (model === 'project') {
    if (ProjectViewStateSchema.safeParse(display).success) return null;
  } else {
    const parsed = ViewStateSchema.safeParse(display);
    if (parsed.success) return parsed.data;
  }
  throw new SurfaceError('INVALID_INPUT', DISPLAY_MODEL_MESSAGE, {
    issues: [{ path: ['display'], message: DISPLAY_MODEL_MESSAGE }],
  });
}

/**
 * Validates a filter against the fields of the view's model (SPEC-021 §4.4 item 1's "shape"
 * half; SPEC-034 §4 for projects).
 */
export function checkFilterShape(
  ctx: Pick<HandlerContext, 'actor' | 'now'>,
  filter: Filter,
  model: ViewModel = 'issue',
): void {
  try {
    // Cycle words name no id yet: with no cycles they become one no row has, which is well formed.
    resolveFilter(
      model === 'project' ? filter : expandCycleWords(filter, []),
      model === 'project' ? PROJECT_FILTER_FIELDS : ISSUE_FILTER_FIELDS,
      {
        now: ctx.now().getTime(),
        // Only to check that a day duration is well formed; nothing is stored from it.
        timeZone: 'UTC',
        me: ctx.actor.userId ?? null,
      },
    );
  } catch (error) {
    if (error instanceof FilterError) throw filterInvalid(error);
    throw error;
  }
}

/**
 * Items 1 and 2 over `filters` and `display` for `scope`, with what the actor (a key's teams
 * already cut out) sees. Throws the first problem's code, with every path in `issues`.
 */
export async function checkScope(
  ctx: Pick<HandlerContext, 'tx' | 'actor'>,
  filters: Filter | null,
  display: ViewState | null,
  scope: ViewScope,
  model: ViewModel = 'issue',
): Promise<void> {
  // A project view's display names no ids, so only its filter is checked (SPEC-034 §5).
  const refs =
    model === 'project'
      ? projectViewScopeReferences(filters)
      : viewScopeReferences(filters, display);
  const lookups = await loadScopeLookups(ctx.tx, ctx.actor, refs);
  const problems =
    model === 'project'
      ? projectViewScopeProblems(filters, scope, lookups)
      : viewScopeProblems(filters, display, scope, lookups);
  const first = problems[0];
  if (first === undefined) return;
  throw new SurfaceError(first.code, first.message, {
    issues: problems.map((p) => ({
      path: p.path.split(/[.[\]]+/).filter(Boolean),
      message: p.message,
    })),
  });
}

/** A team as the locks read it. */
export interface LockedTeam {
  readonly id: string;
  readonly key: string;
  readonly private: boolean;
}

/**
 * Takes `FOR SHARE` on the teams a view write touches, in ascending id (SPEC-011 §4.8: a row that
 * points at a team locks the team first, before the row). The repo reads the view's team
 * `FOR SHARE` again to compute groups, which is why even an edit that doesn't move the view locks
 * its team here, before the view row. Returns the rows as locked; one that is gone is missing.
 */
export async function lockTeamsShared(
  ctx: Pick<HandlerContext, 'tx'>,
  ids: readonly (string | null)[],
): Promise<Map<string, LockedTeam>> {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  if (wanted.length === 0) return new Map();
  const rows = await ctx.tx
    .select({ id: teams.id, key: teams.key, private: teams.private })
    .from(teams)
    .where(inArray(teams.id, wanted))
    .orderBy(asc(teams.id))
    .for('share');
  return new Map(rows.map((r) => [r.id, r]));
}

/** Whether `userId` sees the team: any user sees a public team, a private one only its members. */
export async function userSeesTeam(
  ctx: Pick<HandlerContext, 'tx'>,
  team: LockedTeam,
  userId: string,
): Promise<boolean> {
  if (!team.private) return true;
  const [row] = await ctx.tx
    .select({ userId: teamMemberships.userId })
    .from(teamMemberships)
    .where(and(eq(teamMemberships.teamId, team.id), eq(teamMemberships.userId, userId)))
    .limit(1);
  return row !== undefined;
}

/**
 * Whether the actor still sees a team it has just locked, read fresh: the key's team limit, and
 * for a private team the actor's membership now (the actor's own groups were built before the
 * call). A missing team is not visible. The system actor sees every team.
 */
export async function teamStillVisible(
  ctx: Pick<HandlerContext, 'tx' | 'actor'>,
  team: LockedTeam | undefined,
): Promise<boolean> {
  if (team === undefined) return false;
  const { actor } = ctx;
  if (actor.kind === 'system') return true;
  const limit = keyTeamLimit(actor);
  if (limit !== null && !limit.includes(team.id)) return false;
  if (!team.private) return true;
  return actor.userId !== undefined && (await userSeesTeam(ctx, team, actor.userId));
}

/**
 * Whether the actor sees `row` now, from facts read fresh (the actor's groups and `viewVisibleSql`
 * were built before the call). Two cases, and they differ:
 * - A team in `locked` (the view's team as the executor resolved it, or the team it moves to) is
 *   held `FOR SHARE`, so the membership read here is exact until the call ends. For a view still in
 *   such a team (and for a workspace or personal view, which depend only on the locked row) this
 *   check IS what allows the write.
 * - Any other team is read without a lock (never lock a team after the view row, SPEC-011 §4.8).
 *   Then the view has moved since the executor resolved it, `view.update` answers `CONFLICT` next
 *   whatever this returns, and the read only decides which error: "not found" for a caller who can't
 *   see the team now, `CONFLICT` for one who can. No write ever follows from an unlocked read.
 * A personal view is its owner's alone, and never a limited key's.
 */
export async function viewVisibleNow(
  ctx: Pick<HandlerContext, 'tx' | 'actor'>,
  row: { scope: string; teamId: string | null; ownerId: string },
  locked: ReadonlyMap<string, LockedTeam>,
): Promise<boolean> {
  const { actor } = ctx;
  if (actor.kind === 'system') return true;
  if (row.scope === 'personal') {
    return (
      actor.userId !== undefined && actor.userId === row.ownerId && keyTeamLimit(actor) === null
    );
  }
  if (row.teamId === null) return true;
  const known = locked.get(row.teamId);
  const [fresh] =
    known !== undefined
      ? [known]
      : await ctx.tx
          .select({ id: teams.id, key: teams.key, private: teams.private })
          .from(teams)
          .where(eq(teams.id, row.teamId))
          .limit(1);
  return teamStillVisible(ctx, fresh);
}
