import { cycleDatesProblem, CYCLE_DATES_MESSAGES } from '@surface/domain';
import { cycleUpdate } from '@surface/operations';
import { eq } from 'drizzle-orm';
import { teams } from '../../db/schema/index.js';
import { handler } from '../../executor/context.js';
import { SurfaceError } from '../../executor/errors.js';
import { refNotFound } from '../../executor/refs/sources.js';
import { resolved } from '../teams/shared.js';
import { cycleFacts, cycleOutput, dateInZone, lockSchedule, teamCycles } from './core.js';

export default handler(cycleUpdate, async (ctx, input) => {
  const teamId = resolved(ctx.refs['team'], 'team').id;
  await lockSchedule(ctx, teamId);
  const rows = await teamCycles(ctx, teamId);
  const cycle = rows.find((c) => c.id === resolved(ctx.refs['cycle'], 'cycle').id);
  if (cycle === undefined) throw refNotFound('CycleRef', String(input.cycle), ['cycle']);
  let startsAt = cycle.startsAt;
  let endsAt = cycle.endsAt;
  if (input.startsOn !== undefined || input.endsOn !== undefined) {
    const [team] = await ctx.tx
      .select({ timezone: teams.timezone })
      .from(teams)
      .where(eq(teams.id, teamId));
    const zone = team?.timezone ?? 'UTC';
    if (input.startsOn !== undefined) startsAt = dateInZone(input.startsOn, zone);
    if (input.endsOn !== undefined) endsAt = dateInZone(input.endsOn, zone);
    const problem = cycleDatesProblem(
      cycleFacts(cycle),
      startsAt.getTime(),
      endsAt.getTime(),
      rows.map(cycleFacts),
    );
    if (problem !== undefined) {
      const message = CYCLE_DATES_MESSAGES[problem];
      const path = [input.startsOn === undefined ? 'endsOn' : 'startsOn'];
      throw new SurfaceError('INVALID_INPUT', message, { issues: [{ path, message }] });
    }
  }
  const row = await ctx.repo.update('Cycle', cycle.id, {
    ...(input.name === undefined ? {} : { name: input.name }),
    ...(input.description === undefined ? {} : { description: input.description }),
    startsAt,
    endsAt,
  });
  return cycleOutput(row);
});
