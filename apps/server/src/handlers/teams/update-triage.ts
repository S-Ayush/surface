/**
 * `team.updateTriage` (SPEC-042 §4.5, §6; PLAN-042 S3). The team row is taken `FOR NO KEY
 * UPDATE`, which every path into Triage shares, so no issue enters after it is turned off.
 * Turning it off moves every Triage issue, archived and deleted ones included, to the default
 * status: a settings cascade, so no history, events or notifications.
 */
import { TRIAGE_MESSAGES } from '@surface/domain';
import { teamUpdateTriage } from '@surface/operations';
import { and, asc, eq, sql } from 'drizzle-orm';
import { LOCKS } from '../../db/locks.js';
import { issues, teamMemberships, teams, workflowStatuses } from '../../db/schema/index.js';
import { handler } from '../../executor/context.js';
import { SurfaceError } from '../../executor/errors.js';
import { resolvedIds } from '../issues/shared.js';
import { resolved } from './shared.js';

export default handler(teamUpdateTriage, async (ctx, input) => {
  const { tx } = ctx;
  const teamId = resolved(ctx.refs['team'], 'team').id;
  // First in the lock order (SPEC-011 §4.8): the cascade takes issue rows.
  await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(${LOCKS.issueOrder}::bigint)`);
  const [team] = await tx.select().from(teams).where(eq(teams.id, teamId)).for('no key update');
  if (team === undefined) throw new SurfaceError('NOT_FOUND', 'Team not found.');

  const members = await tx
    .select({
      id: teamMemberships.id,
      userId: teamMemberships.userId,
      triageResponsible: teamMemberships.triageResponsible,
    })
    .from(teamMemberships)
    .where(eq(teamMemberships.teamId, teamId))
    .orderBy(asc(teamMemberships.id));
  let responsible = members.filter((m) => m.triageResponsible).map((m) => m.userId);
  if (input.responsible !== undefined) {
    const named = new Set(resolvedIds(ctx.refs['responsible']));
    const memberIds = new Set(members.map((m) => m.userId));
    if ([...named].some((id) => !memberIds.has(id))) {
      const message = TRIAGE_MESSAGES.responsibleNotMember;
      throw new SurfaceError('INVALID_INPUT', message, {
        issues: [{ path: ['responsible'], message }],
      });
    }
    for (const member of members) {
      const wanted = named.has(member.userId);
      if (wanted !== member.triageResponsible) {
        await ctx.repo.update('TeamMembership', member.id, { triageResponsible: wanted });
      }
    }
    responsible = [...named];
  }

  const enabled = input.enabled ?? team.triageEnabled;
  // The queued issues are locked before the Team row is written: that write raises the team lock
  // to FOR UPDATE, which an edit holding one of these issues would wait for (its history row
  // references the team), and the two would deadlock (SPEC-022 §5).
  const queued = enabled
    ? []
    : await tx
        .select({ id: issues.id })
        .from(issues)
        .innerJoin(workflowStatuses, eq(workflowStatuses.id, issues.statusId))
        .where(and(eq(issues.teamId, teamId), eq(workflowStatuses.category, 'triage')))
        .orderBy(asc(issues.id))
        .for('update', { of: issues });
  if (enabled !== team.triageEnabled) {
    await ctx.repo.update('Team', teamId, { triageEnabled: enabled });
    ctx.emit({
      type: 'team.updated',
      subject: { type: 'team', id: teamId },
      changes: { triageEnabled: { from: team.triageEnabled, to: enabled } },
    });
  }
  if (queued.length > 0) {
    // The default status is Backlog or Unstarted (INV-05): no category timestamp is set.
    await ctx.repo.updateWhere(
      'Issue',
      queued.map((row) => row.id),
      {
        statusId: team.defaultStatusId,
        triagedAt: ctx.now(),
        snoozedUntil: null,
        completedAt: null,
        canceledAt: null,
      },
      { touchUpdatedAt: false },
    );
  }
  return { triageEnabled: enabled, responsible, moved: queued.length };
});
