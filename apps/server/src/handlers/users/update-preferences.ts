// `user.updatePreferences` (SPEC-005 §6, PLAN-005 S7): the actor's own `UserPreferences` row.
import { keyTeamLimit, type RefEntity } from '@surface/domain';
import {
  mergePreferences,
  readPreferences,
  userUpdatePreferences,
  type Preferences,
} from '@surface/operations';
import { and, eq, inArray } from 'drizzle-orm';
import { teamMemberships, users } from '../../db/schema/index.js';
import { handler, type HandlerContext } from '../../executor/context.js';
import { SurfaceError } from '../../executor/errors.js';
import { single } from '../../executor/refs/resolve.js';

export default handler(userUpdatePreferences, async (ctx, input) => {
  const userId = ctx.actor.userId;
  if (userId === undefined) {
    throw new SurfaceError('FORBIDDEN', 'Only a signed-in person has preferences.');
  }
  // Read, merge, write: two changes at once (two tabs) would otherwise each keep only their own
  // field. The user row always exists, so it also covers creating a missing preferences row.
  await ctx.tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, userId))
    .for('no key update');

  const changes: Partial<Preferences> = {
    ...(input.theme === undefined ? {} : { theme: input.theme }),
    ...(input.fontSize === undefined ? {} : { fontSize: input.fontSize }),
    ...(input.home === undefined ? {} : { home: input.home }),
    // Resolved and visibility-checked by the executor (a hidden team is NOT_FOUND).
    ...(input.homeTeam === undefined
      ? {}
      : { homeTeamId: input.homeTeam === null ? null : homeTeamId(single(ctx.refs['homeTeam'])) }),
  };
  if (input.teamOrder !== undefined) {
    changes.teamOrder = await orderedTeamIds(ctx, userId, ctx.refs['teamOrder']);
  }
  const row = await ctx.query.get('UserPreferences', userId);
  const values = mergePreferences(row?.values, changes);
  if (row === undefined) {
    // Setup creates the first Admin's row; anyone else gets theirs on their first change.
    await ctx.repo.insert('UserPreferences', { id: userId, values });
  } else if (JSON.stringify(values) !== JSON.stringify(row.values)) {
    await ctx.repo.update('UserPreferences', userId, { values });
  }
  return visiblePreferences(ctx, readPreferences(values));
});

export const NOT_A_MEMBER_MESSAGE = "You can only order teams you're a member of.";

/**
 * The ids to store, in the order sent (SPEC-021 §3.12). The executor already answered an unknown
 * team and a private team the user isn't in with the same `NOT_FOUND`, so what is left to refuse
 * is a team the user sees and isn't in.
 */
async function orderedTeamIds(
  ctx: HandlerContext,
  userId: string,
  refs: HandlerContext['refs'][string] | undefined,
): Promise<string[]> {
  if (refs === undefined) return [];
  const list: readonly RefEntity[] = Array.isArray(refs) ? refs : [];
  const ids = [...new Set(list.map((team) => team.id))];
  if (ids.length === 0) return [];
  const rows = await ctx.tx
    .select({ teamId: teamMemberships.teamId })
    .from(teamMemberships)
    .where(and(eq(teamMemberships.userId, userId), inArray(teamMemberships.teamId, ids)));
  if (rows.length !== ids.length) {
    throw new SurfaceError('INVALID_INPUT', NOT_A_MEMBER_MESSAGE, {
      issues: [{ path: ['teamOrder'], message: NOT_A_MEMBER_MESSAGE }],
    });
  }
  return ids;
}

/** A key limited to some teams is told only about its teams (SPEC-021 §5.3 item 10). */
function visiblePreferences(ctx: HandlerContext, preferences: Preferences): Preferences {
  const limit = keyTeamLimit(ctx.actor);
  if (limit === null) return preferences;
  const home = preferences.homeTeamId;
  return {
    ...preferences,
    homeTeamId: home !== null && limit.includes(home) ? home : null,
    teamOrder: preferences.teamOrder.filter((id) => limit.includes(id)),
  };
}

function homeTeamId(team: { readonly id: string } | undefined): string {
  if (team === undefined) throw new Error('homeTeam was not resolved');
  return team.id;
}
