import { teamUpdateCycleSettings } from '@surface/operations';
import { and, eq } from 'drizzle-orm';
import { cycles, issues } from '../../db/schema/index.js';
import { handler } from '../../executor/context.js';
import { resolved, teamOutput } from '../teams/shared.js';
import { disableCycles, generateCycles, lockSchedule } from './core.js';

export default handler(teamUpdateCycleSettings, async (ctx, input) => {
  const teamId = resolved(ctx.refs['team'], 'team').id;
  await lockSchedule(ctx, teamId);
  const scheduleChanged =
    input.durationWeeks !== undefined ||
    input.cooldownWeeks !== undefined ||
    input.startWeekday !== undefined;
  if (input.enabled === false) await disableCycles(ctx, teamId);
  else if (scheduleChanged) {
    // Only upcoming cycles with no issues are regenerated; the others keep their dates (§4.4).
    const upcoming = await ctx.tx
      .select({ id: cycles.id })
      .from(cycles)
      .where(and(eq(cycles.teamId, teamId), eq(cycles.state, 'upcoming')))
      .orderBy(cycles.number)
      .for('update');
    const trailing: string[] = [];
    for (const cycle of [...upcoming].reverse()) {
      const [used] = await ctx.tx
        .select({ id: issues.id })
        .from(issues)
        .where(eq(issues.cycleId, cycle.id))
        .limit(1);
      // Numbers stay consecutive, so only a run of empty cycles at the end can go.
      if (used !== undefined) break;
      trailing.push(cycle.id);
    }
    if (trailing.length > 0) {
      await ctx.repo.deleteWhere('Favorite', 'cycleId', trailing);
      await ctx.repo.deleteWhere('Cycle', 'id', trailing);
    }
  }
  const row = await ctx.repo.update('Team', teamId, {
    ...(input.enabled === undefined ? {} : { cyclesEnabled: input.enabled }),
    ...(input.durationWeeks === undefined ? {} : { cycleDurationWeeks: input.durationWeeks }),
    ...(input.cooldownWeeks === undefined ? {} : { cycleCooldownWeeks: input.cooldownWeeks }),
    ...(input.startWeekday === undefined ? {} : { cycleStartWeekday: input.startWeekday }),
    ...(input.upcomingCount === undefined ? {} : { cycleUpcomingCount: input.upcomingCount }),
    ...(input.autoAddStarted === undefined ? {} : { cycleAutoAddStarted: input.autoAddStarted }),
    ...(input.autoAddCompleted === undefined
      ? {}
      : { cycleAutoAddCompleted: input.autoAddCompleted }),
  });
  await generateCycles(ctx, teamId);
  ctx.emit({ type: 'team.updated', subject: { type: 'team', id: teamId }, changes: {} });
  return teamOutput(row);
});
