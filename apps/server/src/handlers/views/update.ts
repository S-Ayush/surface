import { FilterSchema, keyTeamLimit, readViewState, type ViewScope } from '@surface/domain';
import {
  canonicalJson,
  VIEW_MAKE_PERSONAL_MESSAGE,
  VIEW_PERSONAL_OWNER_MESSAGE,
  viewOwnerMustSeeTeamMessage,
  viewUpdate,
} from '@surface/operations';
import { and, eq } from 'drizzle-orm';
import { customViews } from '../../db/schema/index.js';
import { handler } from '../../executor/context.js';
import { SurfaceError } from '../../executor/errors.js';
import { refNotFound } from '../../executor/refs/sources.js';
import type { ModelPatch } from '../../sync/models.js';
import { resolved, teamRef } from '../teams/shared.js';
import { hiddenSettingsOf, viewOutputs, viewVisibleSql } from './access.js';
import {
  checkDisplayFitsModel,
  checkFilterShape,
  checkScope,
  KEY_HIDDEN_SETTINGS_MESSAGE,
  lockTeamsShared,
  STORED_SETTINGS_UNREADABLE_MESSAGE,
  teamStillVisible,
  userSeesTeam,
  VIEW_CHANGED_MESSAGE,
  viewVisibleNow,
} from './write.js';

const teamIdOf = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/**
 * `view.update` (SPEC-021 §6, §3.4, §4.4; PLAN-021 S7a).
 *
 * Lock order (SPEC-011 §4.8): the teams `FOR SHARE` in ascending id (the view's team now and the
 * team it moves to; the repo reads the view's team again for its groups, so a team view always
 * takes it), then the view row `FOR UPDATE`. The row is read again under the lock and compared
 * with what the executor resolved: if its scope or team differ, another call moved it, and the
 * answer is `CONFLICT` (a handler never retries). Nothing locks an issue, label or status, so a
 * value deleted at the same time is just a stale value (E3).
 *
 * A key limited to some teams can write a view it can see, but not replace or move settings it
 * can't read (`KEY_HIDDEN_SETTINGS_MESSAGE`). Its answer hides the settings when a read of the saved
 * view would (SPEC-021 D33).
 */
export default handler(viewUpdate, async (ctx, input) => {
  const ref = resolved(ctx.refs['view'], 'view');
  const target = input.scope !== undefined && typeof input.scope === 'object';
  const newTeam = target ? teamRef(ctx.refs['scope.team']) : undefined;

  const locks = await lockTeamsShared(ctx, [teamIdOf(ref['teamId']), newTeam?.id ?? null]);
  const [row] = await ctx.tx
    .select()
    .from(customViews)
    .where(and(eq(customViews.id, ref.id), viewVisibleSql(ctx.actor)))
    .for('update');
  // Visibility first, from a fresh read (`viewVisibleNow` says which reads are locked). A view
  // still in a team we locked is checked under that lock, and that check allows the write. A view
  // that moved into another team is read without a lock, and the comparison below answers
  // `CONFLICT` for it whatever the read says, so that read only picks the error: "not found" for a
  // caller who has just left that team. `team.removeMember` takes the team row `FOR NO KEY UPDATE`,
  // which our `FOR SHARE` conflicts with.
  if (row === undefined || !(await viewVisibleNow(ctx, row, locks))) {
    throw refNotFound('ViewRef', input.view, ['view']);
  }
  if (row.scope !== ref['scope'] || row.teamId !== teamIdOf(ref['teamId'])) {
    throw new SurfaceError('CONFLICT', VIEW_CHANGED_MESSAGE);
  }
  const lockedNew = newTeam === undefined ? undefined : locks.get(newTeam.id);
  if (newTeam !== undefined && !(await teamStillVisible(ctx, lockedNew))) {
    // What the caller sent (an id, a key or a name), not the row's own key.
    const sent = typeof input.scope === 'object' ? input.scope.team : '';
    throw refNotFound('TeamRef', sent, ['scope', 'team']);
  }

  // Where the view ends up.
  let kind = row.scope;
  let teamId = row.teamId;
  if (typeof input.scope === 'string') {
    kind = input.scope;
    teamId = null;
  } else if (lockedNew !== undefined) {
    kind = 'team';
    teamId = lockedNew.id;
  }
  const scopeChanged = kind !== row.scope || teamId !== row.teamId;
  const replaces = input.filters !== undefined || input.display !== undefined;
  const limited = keyTeamLimit(ctx.actor) !== null;

  if (limited && (replaces || scopeChanged)) {
    // One fixed answer, whatever is hidden: the key learns no more than the marker told it.
    if ((await hiddenSettingsOf(ctx, [row])).has(row.id)) {
      throw new SurfaceError('FORBIDDEN', KEY_HIDDEN_SETTINGS_MESSAGE);
    }
  }

  // The owner (SPEC-021 §3.4 items 5 and 6, E39).
  if (input.owner !== undefined && (row.scope === 'personal' || kind === 'personal')) {
    throw new SurfaceError('INVALID_INPUT', VIEW_PERSONAL_OWNER_MESSAGE, {
      issues: [{ path: ['owner'], message: VIEW_PERSONAL_OWNER_MESSAGE }],
    });
  }
  const becomesPersonal = row.scope !== 'personal' && kind === 'personal';
  if (becomesPersonal) {
    const me = ctx.actor.userId;
    if (me === undefined || (me !== row.ownerId && ctx.actor.role !== 'admin')) {
      throw new SurfaceError('FORBIDDEN', VIEW_MAKE_PERSONAL_MESSAGE);
    }
  }
  const ownerId =
    input.owner !== undefined
      ? resolved(ctx.refs['owner'], 'owner').id
      : becomesPersonal
        ? (ctx.actor.userId ?? row.ownerId)
        : row.ownerId;
  if (kind === 'team' && teamId !== null && (scopeChanged || ownerId !== row.ownerId)) {
    const team = locks.get(teamId);
    if (team === undefined) throw new Error('A team this call locked is missing');
    if (!(await userSeesTeam(ctx, team, ownerId))) {
      const message = viewOwnerMustSeeTeamMessage(team.key);
      throw new SurfaceError('INVALID_INPUT', message, {
        issues: [{ path: [input.owner !== undefined ? 'owner' : 'scope'], message }],
      });
    }
  }

  // The settings the write sets, or all of them when the view moves (item 5 reads the stored ones).
  if (replaces || scopeChanged) {
    const stored = FilterSchema.safeParse(row.filters);
    if (input.filters === undefined && scopeChanged && !stored.success) {
      throw new SurfaceError('INVALID_INPUT', STORED_SETTINGS_UNREADABLE_MESSAGE);
    }
    // The model is the row's and never changes (SPEC-034 §4): a display of the other kind is refused.
    const sentDisplay =
      input.display === undefined ? null : checkDisplayFitsModel(input.display, row.model);
    if (input.filters !== undefined) checkFilterShape(ctx, input.filters, row.model);
    const filters = input.filters ?? (scopeChanged && stored.success ? stored.data : null);
    const display =
      row.model === 'project'
        ? null
        : (sentDisplay ?? (scopeChanged ? readViewState(row.display) : null));
    const scope: ViewScope =
      kind === 'team' && teamId !== null
        ? { kind: 'team', teamId }
        : kind === 'personal'
          ? { kind: 'personal' }
          : { kind: 'workspace' };
    await checkScope(ctx, filters, display, scope, row.model);
  }

  const patch: ModelPatch<'CustomView'> = {};
  if (input.name !== undefined && input.name !== row.name) patch.name = input.name;
  if (input.description !== undefined && input.description !== row.description) {
    patch.description = input.description;
  }
  if (input.icon !== undefined && input.icon !== row.icon) patch.icon = input.icon;
  if (input.color !== undefined && input.color !== row.color) patch.color = input.color;
  if (input.filters !== undefined && canonicalJson(input.filters) !== canonicalJson(row.filters)) {
    patch.filters = input.filters;
  }
  if (input.display !== undefined && canonicalJson(input.display) !== canonicalJson(row.display)) {
    patch.display = input.display;
  }
  if (scopeChanged) {
    patch.scope = kind;
    patch.teamId = teamId;
  }
  if (ownerId !== row.ownerId) patch.ownerId = ownerId;

  // A call that changes nothing writes nothing: no row, no log, no `updatedAt`.
  const saved =
    Object.keys(patch).length === 0 ? row : await ctx.repo.update('CustomView', row.id, patch);
  const [output] = await viewOutputs(ctx, [saved]);
  if (output === undefined) throw new Error('view.update produced no output');
  return output;
});
