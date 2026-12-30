/**
 * Cycle operations (SPEC-032 §6). Cycles are created and closed by the server, so none of these
 * predicts anything on the client: the delta carries the result.
 */
import { CycleRef, CYCLE_STATES, scopedTo, TeamRef } from '@surface/domain';
import { z } from 'zod';
import { defineOperation } from '../define.js';
import { TeamSchema } from './team.js';
import { Timestamp } from './shared.js';
import { connectionOf, listInput } from '../list.js';

export const CycleSchema = z.object({
  id: z.uuid(),
  number: z.int(),
  /** The cycle's name, or "Cycle N". */
  name: z.string(),
  description: z.string().nullable(),
  startsAt: Timestamp,
  endsAt: Timestamp,
  state: z.enum(CYCLE_STATES),
  completedAt: Timestamp.nullable(),
});

const Amount = z.object({ count: z.int(), points: z.int() });
const Totals = z.object({ scope: Amount, started: Amount, completed: Amount });

export const CycleProgressSchema = z.object({
  totals: Totals,
  series: z.array(z.object({ at: Timestamp, totals: Totals })),
  /** True for a cycle that has ended: the numbers were frozen when it closed. */
  frozen: z.boolean(),
});

const teamCycle = { team: TeamRef, cycle: scopedTo(CycleRef, 'team') };

export const cycleList = defineOperation({
  name: 'cycle.list',
  kind: 'query',
  domain: 'cycle',
  summary: 'List a team’s cycles',
  description:
    'Lists a team’s cycles, oldest first, with their dates and state. Filter by number, name, state, startsAt, endsAt or completedAt.',
  keywords: ['list cycles', 'sprints', 'upcoming cycles', 'past cycles'],
  input: z.object({ ...listInput, team: TeamRef }),
  output: connectionOf(CycleSchema),
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ team: 'ENG' }],
});

export const cycleGet = defineOperation({
  name: 'cycle.get',
  kind: 'query',
  domain: 'cycle',
  summary: 'Get one cycle of a team',
  description: 'Returns one cycle of a team, by number, id, or current, next or previous.',
  keywords: ['current cycle', 'get cycle', 'current sprint'],
  input: z.object(teamCycle),
  output: CycleSchema,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ team: 'ENG', cycle: 'current' }],
});

export const cycleProgress = defineOperation({
  name: 'cycle.progress',
  kind: 'query',
  domain: 'cycle',
  summary: 'Scope, started and completed work of a cycle',
  description:
    'Returns a cycle’s scope, started and completed totals by issue count and points, with a daily series for the graph. A cycle that has ended returns the numbers frozen when it closed.',
  keywords: ['cycle progress', 'burn up', 'cycle graph', 'sprint progress'],
  input: z.object(teamCycle),
  output: CycleProgressSchema,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ team: 'ENG', cycle: 'current' }],
});

const CycleDate = z.iso.date('Use a calendar date, like 2026-12-21');

export const cycleUpdate = defineOperation({
  name: 'cycle.update',
  kind: 'mutation',
  domain: 'cycle',
  summary: 'Rename a cycle or move a future one',
  description:
    'Changes a cycle’s name or description (null clears either). startsOn and endsOn move an upcoming cycle: dates in the team’s timezone, endsOn exclusive. They can’t overlap another cycle.',
  keywords: ['rename cycle', 'change cycle dates', 'edit cycle'],
  input: z.object({
    ...teamCycle,
    name: z.string().trim().min(1).max(120).nullable().optional(),
    description: z.string().max(2000).nullable().optional(),
    startsOn: CycleDate.optional(),
    endsOn: CycleDate.optional(),
  }),
  output: CycleSchema,
  permission: (p, { team }) => p.admin() || p.teamMember(team),
  destructive: false,
  examples: [{ team: 'ENG', cycle: 'next', name: 'Launch week' }],
});

export const teamUpdateCycleSettings = defineOperation({
  name: 'team.updateCycleSettings',
  kind: 'mutation',
  domain: 'team',
  summary: 'Turn cycles on or off for a team, and set their schedule',
  description:
    'Changes a team’s cycle settings. Turning cycles on creates the upcoming cycles. Turning them off ends the current cycle without rollover, removes open issues from it and deletes the upcoming cycles. startWeekday is 0 (Sunday) to 6 (Saturday).',
  keywords: ['enable cycles', 'cycle settings', 'sprint length', 'cooldown', 'auto add to cycle'],
  input: z.object({
    team: TeamRef,
    enabled: z.boolean().optional(),
    durationWeeks: z.int().min(1).max(8).optional(),
    cooldownWeeks: z.int().min(0).max(2).optional(),
    startWeekday: z.int().min(0).max(6).optional(),
    upcomingCount: z.int().min(1).max(15).optional(),
    autoAddStarted: z.boolean().optional(),
    autoAddCompleted: z.boolean().optional(),
  }),
  output: TeamSchema,
  permission: (p, { team }) => p.admin() || p.teamMember(team),
  destructive: false,
  examples: [{ team: 'ENG', enabled: true, durationWeeks: 2 }],
});

export const cycleTick = defineOperation({
  name: 'cycle.tick',
  kind: 'mutation',
  domain: 'cycle',
  summary: 'Run one step of a team’s cycle schedule (the cycles job)',
  description:
    'Closes, rolls over, activates or generates a team’s cycles, one bounded step per call. Only the cycles job calls it. more is true while another step is due.',
  keywords: ['cycle job', 'cycle rollover'],
  input: z.object({ team: TeamRef }),
  output: z.object({ more: z.boolean() }),
  systemOnly: true,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ team: 'ENG' }],
});
