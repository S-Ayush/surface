/**
 * The cycle schedule on Postgres (SPEC-032 §4.3, §4.4). Every write goes through the repo.
 *
 * Locks: a team's schedule changes are serialised by a transaction advisory lock, never by the
 * team row: an issue create holds its cycle `FOR SHARE` and then takes the team row, so a tick
 * that held the team row while waiting for a cycle would deadlock with it. After the advisory
 * lock the order is cycle rows, then issue rows, the order an issue edit uses.
 */
import {
  firstCycleBounds,
  issuePoints,
  nextCycleBounds,
  progressSeries,
  progressTotals,
  startOfLocalDay,
  cycleDisplayName,
  type CycleFacts,
  type ProgressSpan,
} from '@surface/domain';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { LOCK_CLASSES } from '../../db/locks.js';
import { cycles, issues, teams, workflowStatuses } from '../../db/schema/index.js';
import { uuidv7 } from '../../db/uuidv7.js';
import type { HandlerContext } from '../../executor/context.js';
import { writePlanningHistory } from '../../issues/planning-history.js';
import type { ModelRow } from '../../sync/models.js';

export type CycleRow = ModelRow<'Cycle'>;
type Ctx = Pick<HandlerContext, 'tx' | 'repo' | 'now' | 'actor'>;

/** Issues rolled per transaction (§4.3 step 2). */
export const ROLL_BATCH = 500;
const DAY_MS = 86_400_000;

export async function lockSchedule(ctx: Ctx, teamId: string): Promise<void> {
  await ctx.tx.execute(
    sql`SELECT pg_advisory_xact_lock(${LOCK_CLASSES.cycleSchedule}::int, hashtext(${teamId}))`,
  );
}

export function teamCycles(ctx: Pick<Ctx, 'tx'>, teamId: string) {
  return ctx.tx.select().from(cycles).where(eq(cycles.teamId, teamId)).orderBy(asc(cycles.number));
}

type StoredCycle = Awaited<ReturnType<typeof teamCycles>>[number];

export function cycleFacts(row: StoredCycle): CycleFacts {
  if (
    row.state !== 'upcoming' &&
    row.state !== 'active' &&
    row.state !== 'closing' &&
    row.state !== 'completed'
  ) {
    throw new Error(`Cycle ${row.id} has an unknown state`);
  }
  return {
    id: row.id,
    number: row.number,
    state: row.state,
    startsAt: row.startsAt.getTime(),
    endsAt: row.endsAt.getTime(),
  };
}

export function cycleOutput(row: StoredCycle | CycleRow) {
  const facts = cycleFacts(row);
  return {
    id: row.id,
    number: row.number,
    name: cycleDisplayName(row),
    description: row.description,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    state: facts.state,
    completedAt: row.completedAt?.toISOString() ?? null,
  };
}

async function teamSettings(ctx: Ctx, teamId: string) {
  const [team] = await ctx.tx.select().from(teams).where(eq(teams.id, teamId));
  if (team === undefined) throw new Error(`Team ${teamId} is gone`);
  return team;
}

/** Creates upcoming cycles until the team has its configured number (§4.3 step 5). */
export async function generateCycles(ctx: Ctx, teamId: string): Promise<void> {
  const team = await teamSettings(ctx, teamId);
  if (!team.cyclesEnabled) return;
  const rows = await teamCycles(ctx, teamId);
  const settings = {
    durationWeeks: team.cycleDurationWeeks,
    cooldownWeeks: team.cycleCooldownWeeks,
    startWeekday: team.cycleStartWeekday,
  };
  const now = ctx.now();
  const last = rows.at(-1);
  let number = last?.number ?? 0;
  let end = last?.endsAt;
  let upcoming = rows.filter((c) => c.state === 'upcoming').length;
  const open = rows.some((c) => c.state === 'active' || c.state === 'closing');
  const add = async (bounds: { startsAt: Date; endsAt: Date }, state: 'active' | 'upcoming') => {
    number += 1;
    await ctx.repo.insert('Cycle', {
      id: uuidv7(),
      teamId,
      number,
      name: null,
      description: null,
      ...bounds,
      state,
      completedAt: null,
      snapshot: null,
    });
    end = bounds.endsAt;
  };
  if (!open && upcoming === 0) {
    // Nothing running and nothing planned: start from today unless the last cycle reaches past it.
    const first =
      end !== undefined && end > now
        ? nextCycleBounds(settings, end, team.timezone)
        : firstCycleBounds(settings, now, team.timezone);
    const startsAt = end !== undefined && first.startsAt < end ? end : first.startsAt;
    const bounds = { startsAt, endsAt: first.endsAt };
    const state = bounds.startsAt <= now ? 'active' : 'upcoming';
    await add(bounds, state);
    if (state === 'upcoming') upcoming += 1;
  }
  while (upcoming < team.cycleUpcomingCount && end !== undefined) {
    await add(nextCycleBounds(settings, end, team.timezone), 'upcoming');
    upcoming += 1;
  }
}

/** The numbers and daily series of one cycle's issues, as of `now` (§4.5). */
export async function computeProgress(ctx: Ctx, cycle: StoredCycle) {
  const team = await teamSettings(ctx, cycle.teamId);
  const weighting = {
    estimateScale: team.estimateScale,
    estimateCountUnestimatedAsOne: team.estimateCountUnestimatedAsOne,
  };
  const rows = await ctx.tx
    .select({
      estimate: issues.estimate,
      category: workflowStatuses.category,
      createdAt: issues.createdAt,
      startedAt: issues.startedAt,
      completedAt: issues.completedAt,
      canceledAt: issues.canceledAt,
    })
    .from(issues)
    .innerJoin(workflowStatuses, eq(workflowStatuses.id, issues.statusId))
    .where(and(eq(issues.cycleId, cycle.id), isNull(issues.deletedAt)));
  const issuesNow = rows.map((row) => ({
    category: row.category,
    points: issuePoints(row.estimate, weighting),
  }));
  const spans: ProgressSpan[] = rows.map((row) => ({
    points: issuePoints(row.estimate, weighting),
    addedAt: Math.max(row.createdAt.getTime(), cycle.startsAt.getTime()),
    removedAt: null,
    startedAt: row.startedAt?.getTime() ?? null,
    completedAt: row.completedAt?.getTime() ?? null,
    canceledAt:
      row.category === 'duplicate' ? cycle.startsAt.getTime() : (row.canceledAt?.getTime() ?? null),
  }));
  const until = Math.min(ctx.now().getTime(), cycle.endsAt.getTime());
  const instants: number[] = [];
  for (let at = cycle.startsAt.getTime(); at < until; at += DAY_MS) instants.push(at);
  if (until > cycle.startsAt.getTime()) instants.push(until);
  return {
    totals: progressTotals(issuesNow),
    series: progressSeries(spans, instants).map((p) => ({
      at: new Date(p.at).toISOString(),
      totals: p.totals,
    })),
  };
}

/** One bounded step of §4.3. Returns true while another step may be due. */
export async function tickTeam(ctx: Ctx, teamId: string): Promise<boolean> {
  await lockSchedule(ctx, teamId);
  const team = await teamSettings(ctx, teamId);
  if (!team.cyclesEnabled) return false;
  const rows = await teamCycles(ctx, teamId);
  const now = ctx.now();

  const closing = rows.find((c) => c.state === 'closing');
  if (closing !== undefined) {
    let next = rows.find((c) => c.state === 'upcoming');
    if (next === undefined) {
      // E-8: nowhere to roll to yet.
      await generateCycles(ctx, teamId);
      return true;
    }
    const [target] = await ctx.tx.select().from(cycles).where(eq(cycles.id, next.id)).for('share');
    next = target;
    if (next === undefined) return true;
    const batch = await ctx.tx
      .select({ id: issues.id, teamId: issues.teamId })
      .from(issues)
      .innerJoin(workflowStatuses, eq(workflowStatuses.id, issues.statusId))
      .where(
        and(
          eq(issues.cycleId, closing.id),
          isNull(issues.deletedAt),
          isNull(issues.archivedAt),
          inArray(workflowStatuses.category, ['unstarted', 'started']),
        ),
      )
      .orderBy(asc(issues.id))
      .limit(ROLL_BATCH)
      .for('update', { of: issues });
    for (const issue of batch) {
      await ctx.repo.update('Issue', issue.id, { cycleId: next.id });
      await writePlanningHistory(ctx, issue, 'rolled_over', {
        cycle: { from: { id: closing.id }, to: { id: next.id } },
      });
    }
    if (batch.length === 0) {
      await ctx.repo.update('Cycle', closing.id, { state: 'completed', completedAt: now });
    }
    return true;
  }

  const active = rows.find((c) => c.state === 'active');
  if (active !== undefined) {
    if (active.endsAt > now) {
      await generateCycles(ctx, teamId);
      return false;
    }
    const [locked] = await ctx.tx
      .select()
      .from(cycles)
      .where(eq(cycles.id, active.id))
      .for('update');
    if (locked?.state !== 'active') return true;
    const snapshot = await computeProgress(ctx, locked);
    await ctx.repo.update('Cycle', locked.id, { state: 'closing', snapshot });
    return true;
  }

  const due = rows.find((c) => c.state === 'upcoming');
  if (due !== undefined && due.startsAt <= now) {
    await ctx.repo.update('Cycle', due.id, { state: 'active' });
    return true;
  }
  await generateCycles(ctx, teamId);
  return false;
}

/** Turning cycles off (§4.4): no rollover, open issues leave, upcoming cycles go. */
export async function disableCycles(ctx: Ctx, teamId: string): Promise<void> {
  const rows = await ctx.tx
    .select()
    .from(cycles)
    .where(and(eq(cycles.teamId, teamId), inArray(cycles.state, ['upcoming', 'active', 'closing'])))
    .orderBy(asc(cycles.id))
    .for('update');
  if (rows.length === 0) return;
  const open = await ctx.tx
    .select({ id: issues.id })
    .from(issues)
    .innerJoin(workflowStatuses, eq(workflowStatuses.id, issues.statusId))
    .where(
      and(
        inArray(
          issues.cycleId,
          rows.map((c) => c.id),
        ),
        sql`(${workflowStatuses.category} IN ('backlog', 'unstarted', 'started') OR ${issues.cycleId} IN (SELECT id FROM cycles WHERE team_id = ${teamId} AND state = 'upcoming'))`,
      ),
    )
    .orderBy(asc(issues.id))
    .for('update', { of: issues });
  if (open.length > 0) {
    await ctx.repo.updateWhere(
      'Issue',
      open.map((i) => i.id),
      { cycleId: null },
      { touchUpdatedAt: false },
    );
  }
  for (const cycle of rows) {
    if (cycle.state === 'upcoming') {
      // A completed cycle stays favorited; a deleted upcoming one takes its favorites (SPEC-034 E-3).
      await ctx.repo.deleteWhere('Favorite', 'cycleId', [cycle.id]);
      await ctx.repo.deleteWhere('Cycle', 'id', [cycle.id]);
    } else {
      const snapshot = cycle.snapshot ?? (await computeProgress(ctx, cycle));
      await ctx.repo.update('Cycle', cycle.id, {
        state: 'completed',
        completedAt: ctx.now(),
        snapshot,
      });
    }
  }
}

/** A calendar date as the instant it starts in the team's timezone. */
export function dateInZone(date: string, timezone: string): Date {
  return startOfLocalDay(new Date(`${date}T12:00:00Z`), timezone);
}
