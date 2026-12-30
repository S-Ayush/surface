/**
 * The M3 properties of an issue write: cycle, project, milestone and parent (SPEC-030 §4.1,
 * SPEC-032 §4.2, SPEC-033 §4). `planIssueWrite` runs before `createIssue`/`updateIssue`, because
 * every row it locks comes before the issue row in the lock order; `applyIssuePlan` runs after,
 * under the issue lock those took.
 */
import {
  autoAddCycle,
  cycleAcceptsIssues,
  cycleAfterReopen,
  cycleDisplayName,
  cycleEndedMessage,
  cyclePromotesStatus,
  inheritsParentCycle,
  isStatusCategory,
  issueJoinsProject,
  jitterFromId,
  keyBetween,
  parentChangeProblem,
  parentScopeAllows,
  PARENT_MESSAGES,
  projectTeamId,
  PROJECT_MESSAGES,
  TRIAGE_MESSAGES,
  triageEntry,
  type StatusCategory,
} from '@surface/domain';
import { and, asc, desc, eq, isNotNull, sql } from 'drizzle-orm';
import { LOCK_CLASSES, LOCKS } from '../../db/locks.js';
import {
  cycles,
  issues,
  projectMilestones,
  projects,
  projectTeams,
  teams,
  workflowStatuses,
} from '../../db/schema/index.js';
import type { HandlerContext } from '../../executor/context.js';
import { SurfaceError } from '../../executor/errors.js';
import { writePlanningHistory } from '../../issues/planning-history.js';
import type { ModelPatch } from '../../sync/models.js';
import { cycleFacts } from '../cycles/core.js';
import type { IssueRow } from './core.js';

/** Resolved ids from the input. `undefined` leaves a property alone, `null` clears it. */
export interface PlanningInput {
  readonly cycleId?: string | null | undefined;
  readonly projectId?: string | null | undefined;
  readonly milestoneId?: string | null | undefined;
  readonly parentId?: string | null | undefined;
}

export interface IssuePlan {
  /** The status the write must use instead of the input's: a Backlog issue put in a cycle. */
  readonly statusId?: string | undefined;
  readonly input: PlanningInput;
  /** Set when a rule may move the issue's cycle without the input naming one. */
  readonly cycleRule?: (before: IssueRow | undefined) => string | null | undefined;
  readonly subIssueSortOrder?: string | null | undefined;
  /** A new sub-issue's priority when none is given (SPEC-030 AC-1). */
  readonly parentPriority?: number | undefined;
  /** The issue's team must join this project (INV-17): written by `applyIssuePlan`, not before. */
  readonly join?: { readonly projectId: string; readonly teamId: string } | undefined;
}

export const NO_PLAN: IssuePlan = { input: {} };

/** An id no status has, for a lookup that should find nothing. */
const NO_STATUS = '00000000-0000-0000-0000-000000000000';

function invalid(field: string, message: string): SurfaceError {
  return new SurfaceError('INVALID_INPUT', message, { issues: [{ path: [field], message }] });
}
function conflict(field: string, message: string): SurfaceError {
  return new SurfaceError('CONFLICT', message, { issues: [{ path: [field], message }] });
}

async function categoryOf(
  ctx: HandlerContext,
  statusId: string,
): Promise<StatusCategory | undefined> {
  const [row] = await ctx.tx
    .select({ category: workflowStatuses.category })
    .from(workflowStatuses)
    .where(eq(workflowStatuses.id, statusId));
  return row !== undefined && isStatusCategory(row.category) ? row.category : undefined;
}

/** One lock for every parent change: two concurrent ones could otherwise close a loop (INV-09). */
export async function lockIssueTree(ctx: Pick<HandlerContext, 'tx'>): Promise<void> {
  await ctx.tx.execute(sql`SELECT pg_advisory_xact_lock(${LOCK_CLASSES.issueTree}::int, 0)`);
}

/** The parent exists, and its team may hold a sub-issue of `teamId`'s. */
export function assertParent<
  P extends { readonly teamId: string; readonly deletedAt: Date | null; readonly private: boolean },
>(teamId: string, parent: P | undefined): asserts parent is P {
  if (parent === undefined || parent.deletedAt !== null) {
    throw conflict('parent', 'That issue was deleted. Pick another parent.');
  }
  if (!parentScopeAllows(teamId, { id: parent.teamId, private: parent.private })) {
    throw invalid('parent', PARENT_MESSAGES.scope);
  }
}

/** INV-09: `chain` is the parent and its ancestors, `height` the depth under the moved issue. */
export function assertNoLoop(
  issueId: string | undefined,
  chain: readonly string[],
  height: number,
): void {
  const problem = parentChangeProblem(issueId ?? '', chain, height);
  if (problem !== undefined) throw invalid('parent', PARENT_MESSAGES[problem]);
}

async function checkParent(
  ctx: HandlerContext,
  teamId: string,
  issueId: string | undefined,
  parentId: string,
) {
  const [parent] = await ctx.tx
    .select({
      id: issues.id,
      teamId: issues.teamId,
      deletedAt: issues.deletedAt,
      cycleId: issues.cycleId,
      projectId: issues.projectId,
      priority: issues.priority,
      private: teams.private,
    })
    .from(issues)
    .innerJoin(teams, eq(teams.id, issues.teamId))
    .where(eq(issues.id, parentId));
  assertParent(teamId, parent);
  const chain = await ctx.tx.execute<{ id: string }>(sql`
    WITH RECURSIVE up(id, parent_id, depth) AS (
      SELECT id, parent_id, 0 FROM issues WHERE id = ${parentId}::uuid
      UNION ALL
      SELECT i.id, i.parent_id, up.depth + 1 FROM issues i JOIN up ON i.id = up.parent_id
       WHERE up.depth < 64
    )
    SELECT id FROM up ORDER BY depth`);
  let height = 0;
  if (issueId !== undefined) {
    const { rows } = await ctx.tx.execute<{ height: number }>(sql`
      WITH RECURSIVE down(id, depth) AS (
        SELECT id, 0 FROM issues WHERE id = ${issueId}::uuid
        UNION ALL
        SELECT i.id, down.depth + 1 FROM issues i JOIN down ON i.parent_id = down.id
         WHERE down.depth < 64
      )
      SELECT max(depth)::int AS height FROM down`);
    height = rows[0]?.height ?? 0;
  }
  assertNoLoop(
    issueId,
    chain.rows.map((r) => r.id),
    height,
  );
  return parent;
}

/** The sort key of a new last sub-issue of `parentId`. */
async function lastChildKey(ctx: HandlerContext, parentId: string, seed: string): Promise<string> {
  const [last] = await ctx.tx
    .select({ key: issues.subIssueSortOrder })
    .from(issues)
    .where(and(eq(issues.parentId, parentId), isNotNull(issues.subIssueSortOrder)))
    .orderBy(desc(issues.subIssueSortOrder))
    .limit(1);
  return keyBetween(last?.key ?? null, null, jitterFromId(seed));
}

/**
 * The checks and the sort key of putting `issueId` under `parentId` (INV-09). Reads only.
 */
export async function planParent(
  ctx: HandlerContext,
  teamId: string,
  issueId: string | undefined,
  parentId: string,
  seed: string,
) {
  const parent = await checkParent(ctx, teamId, issueId, parentId);
  return { parent, subIssueSortOrder: await lastChildKey(ctx, parent.id, seed || parent.id) };
}

/** Locks the project row and says whether the issue's team must be added to it (INV-17). */
async function joinProject(
  ctx: HandlerContext,
  projectId: string,
  teamId: string,
): Promise<boolean> {
  const [project] = await ctx.tx
    .select({ id: projects.id, leadTeamId: projects.leadTeamId, deletedAt: projects.deletedAt })
    .from(projects)
    .where(eq(projects.id, projectId))
    .for('no key update');
  assertProject(project);
  const taking = await ctx.tx
    .select({ id: teams.id, private: teams.private, name: teams.name })
    .from(projectTeams)
    .innerJoin(teams, eq(teams.id, projectTeams.teamId))
    .where(eq(projectTeams.projectId, projectId));
  const [team] = await ctx.tx
    .select({ id: teams.id, private: teams.private })
    .from(teams)
    .where(eq(teams.id, teamId));
  return decideJoin(project, taking, team);
}

export function assertProject<P extends { readonly deletedAt: Date | null }>(
  project: P | undefined,
): asserts project is P {
  if (project === undefined || project.deletedAt !== null) {
    throw conflict('project', 'That project was deleted. Pick another project.');
  }
}

/** Whether the team must be added to the project; a private project takes no other team. */
export function decideJoin(
  project: { readonly leadTeamId: string },
  taking: readonly { readonly id: string; readonly private: boolean; readonly name: string }[],
  team: { readonly id: string; readonly private: boolean } | undefined,
): boolean {
  if (team === undefined) throw conflict('project', 'That team was deleted.');
  const decision = issueJoinsProject({ leadTeamId: project.leadTeamId, teams: [...taking] }, team);
  if (!decision.ok) {
    const owner = taking.find((t) => t.id === project.leadTeamId);
    throw invalid('project', PROJECT_MESSAGES.privateProject(owner?.name ?? 'another team'));
  }
  return decision.addTeam;
}

export function assertMilestone<M extends { readonly projectId: string }>(
  milestone: M | undefined,
): asserts milestone is M {
  if (milestone === undefined)
    throw conflict('milestone', 'That milestone was deleted. Pick another milestone.');
}

export function assertMilestoneProject(
  milestone: { readonly projectId: string },
  projectId: string | null | undefined,
): void {
  if (milestone.projectId !== projectId) {
    throw invalid(
      'milestone',
      'That milestone belongs to another project. Pick one from the issue’s project.',
    );
  }
}

async function addTeam(ctx: HandlerContext, projectId: string, teamId: string): Promise<void> {
  const id = projectTeamId(projectId, teamId);
  // Another element of the same call may have added it.
  const [held] = await ctx.tx
    .select({ id: projectTeams.id })
    .from(projectTeams)
    .where(eq(projectTeams.id, id));
  if (held === undefined) await ctx.repo.insert('ProjectTeam', { id, projectId, teamId });
}

export interface PlanRequest {
  readonly teamId: string;
  /** Absent for a create. */
  readonly issueId?: string | undefined;
  /** The new issue's id, for its sub-issue sort key. */
  readonly newId?: string | undefined;
  readonly statusId?: string | undefined;
  /**
   * The category the issue is leaving, when the caller's own rule fixes it (accept and decline
   * require Triage under the issue lock): the issue is then not read before that lock.
   */
  readonly previousCategory?: StatusCategory | undefined;
  readonly input: PlanningInput;
}

export async function planIssueWrite(
  ctx: HandlerContext,
  request: PlanRequest,
): Promise<IssuePlan> {
  const { teamId, issueId } = request;
  let { input } = request;
  const creating = issueId === undefined;
  const touches = Object.values(input).some((v) => v !== undefined);
  if (!creating && !touches && request.statusId === undefined) return NO_PLAN;

  // The order lock is first in the lock order; taking it shared again later is free.
  await ctx.tx.execute(sql`SELECT pg_advisory_xact_lock_shared(${LOCKS.issueOrder}::bigint)`);

  let subIssueSortOrder: string | null | undefined;
  let parent: Awaited<ReturnType<typeof checkParent>> | undefined;
  if (input.parentId !== undefined) {
    await lockIssueTree(ctx);
    if (input.parentId === null) subIssueSortOrder = null;
    else {
      ({ parent, subIssueSortOrder } = await planParent(
        ctx,
        teamId,
        issueId,
        input.parentId,
        issueId ?? request.newId ?? '',
      ));
    }
  }

  if (
    creating &&
    parent !== undefined &&
    input.projectId === undefined &&
    parent.projectId !== null
  ) {
    // A sub-issue starts in its parent's project, when its team may join it.
    const [shared] = await ctx.tx
      .select({ id: projectTeams.id })
      .from(projectTeams)
      .where(and(eq(projectTeams.projectId, parent.projectId), eq(projectTeams.teamId, teamId)));
    if (shared !== undefined) input = { ...input, projectId: parent.projectId };
  }
  // SPEC-042 §5: a new issue, and any change that sets the Triage status, shares the team row
  // first, so no issue enters Triage after `team.updateTriage` turned it off.
  if (creating || (await categoryOf(ctx, request.statusId ?? NO_STATUS)) === 'triage') {
    await ctx.tx.select({ id: teams.id }).from(teams).where(eq(teams.id, teamId)).for('share');
  }

  let join: IssuePlan['join'];
  if (input.projectId !== undefined && input.projectId !== null) {
    if (await joinProject(ctx, input.projectId, teamId)) {
      join = { projectId: input.projectId, teamId };
    }
  }
  if (input.milestoneId !== undefined && input.milestoneId !== null) {
    const [milestone] = await ctx.tx
      .select({ projectId: projectMilestones.projectId })
      .from(projectMilestones)
      .where(eq(projectMilestones.id, input.milestoneId))
      .for('share');
    assertMilestone(milestone);
    let projectId = input.projectId;
    if (projectId === undefined && issueId !== undefined) {
      const [current] = await ctx.tx
        .select({ projectId: issues.projectId })
        .from(issues)
        .where(eq(issues.id, issueId));
      projectId = current?.projectId ?? null;
    }
    assertMilestoneProject(milestone, projectId);
  }

  const [team] = await ctx.tx.select().from(teams).where(eq(teams.id, teamId));
  const parentPriority = creating ? parent?.priority : undefined;
  if (team === undefined) return { input, subIssueSortOrder, parentPriority, join };
  // A team without cycles takes no cycle locks. With them, they come before the issue row.
  const teamCycles =
    team.cyclesEnabled || typeof input.cycleId === 'string'
      ? await ctx.tx
          .select()
          .from(cycles)
          .where(eq(cycles.teamId, teamId))
          .orderBy(asc(cycles.id))
          .for('share')
      : [];
  const facts = teamCycles.map(cycleFacts);

  const [current] =
    issueId === undefined || request.previousCategory !== undefined
      ? []
      : await ctx.tx
          .select({ statusId: issues.statusId })
          .from(issues)
          .where(eq(issues.id, issueId));
  // A non-member's new issue goes to Triage whatever else the rules would pick (§4.2).
  const member = ctx.actor.memberOf.includes(teamId);
  const filed = creating && triageEntry({ triageEnabled: team.triageEnabled, member }) === 'triage';
  const statusId = request.statusId ?? current?.statusId ?? team.defaultStatusId;
  const category = filed
    ? 'triage'
    : statusId === null
      ? undefined
      : await categoryOf(ctx, statusId);
  const previousCategory =
    request.previousCategory ??
    (current === undefined ? undefined : await categoryOf(ctx, current.statusId));

  if (input.cycleId === undefined && parent !== undefined && creating && category !== undefined) {
    const parentCycle = facts.find((c) => c.id === parent.cycleId);
    if (parentCycle && inheritsParentCycle(category) && cycleAcceptsIssues(parentCycle.state)) {
      input = { ...input, cycleId: parentCycle.id };
    }
  }

  // On a create `null` only says "don't inherit": the team's own auto-add still applies.
  if (creating && input.cycleId === null) input = { ...input, cycleId: undefined };

  if (filed && typeof input.cycleId === 'string') {
    throw invalid('cycle', TRIAGE_MESSAGES.cycleGiven(team.key));
  }
  const decision = decideCycle({ input, team, teamCycles, category, previousCategory });
  let promoted: string | undefined;
  if (decision.promote) {
    const [first] = await ctx.tx
      .select({ id: workflowStatuses.id })
      .from(workflowStatuses)
      .where(and(eq(workflowStatuses.teamId, teamId), eq(workflowStatuses.category, 'unstarted')))
      .orderBy(asc(workflowStatuses.position))
      .limit(1);
    promoted = first?.id;
  }
  const { cycleRule } = decision;

  return { statusId: promoted, input, cycleRule, subIssueSortOrder, parentPriority, join };
}

/**
 * The cycle rules of one write (SPEC-032 §4.2): refuses a cycle that takes no issue, says whether
 * a Backlog issue moves on to the first unstarted status, and gives the rule that may move the
 * cycle when the input names none. A Triage issue has no cycle (INV-14): naming one is refused,
 * and entering Triage takes the held one away.
 */
export function decideCycle(facts: {
  readonly input: PlanningInput;
  readonly team: {
    readonly cycleAutoAddStarted: boolean;
    readonly cycleAutoAddCompleted: boolean;
  };
  readonly teamCycles: readonly (typeof cycles.$inferSelect)[];
  readonly category: StatusCategory | undefined;
  readonly previousCategory: StatusCategory | undefined;
}): { readonly promote: boolean; readonly cycleRule: IssuePlan['cycleRule'] } {
  const { input, team, teamCycles, category, previousCategory } = facts;
  let promote = false;
  if (category === 'triage' && typeof input.cycleId === 'string') {
    throw invalid('cycle', TRIAGE_MESSAGES.cycleOnTriage);
  }
  if (input.cycleId !== undefined && input.cycleId !== null) {
    const target = teamCycles.find((c) => c.id === input.cycleId);
    if (target === undefined)
      throw conflict('cycle', 'That cycle was deleted. Pick another cycle.');
    if (!cycleAcceptsIssues(cycleFacts(target).state)) {
      throw conflict('cycle', cycleEndedMessage(cycleDisplayName(target)));
    }
    promote = category !== undefined && cyclePromotesStatus(category);
  }

  let cycleRule: IssuePlan['cycleRule'];
  const all = teamCycles.map(cycleFacts);
  const statusChanged = category !== undefined && category !== previousCategory;
  if (input.cycleId === undefined && statusChanged && category === 'triage') {
    cycleRule = () => null;
  } else if (input.cycleId === undefined && all.length > 0 && statusChanged) {
    cycleRule = (before) => {
      const held = all.find((c) => c.id === before?.cycleId);
      const open = category === 'backlog' || category === 'unstarted' || category === 'started';
      if (held !== undefined) return open ? cycleAfterReopen(held, all)?.cycleId : undefined;
      if (category === 'started' && !team.cycleAutoAddStarted) return undefined;
      if (category === 'completed' && !team.cycleAutoAddCompleted) return undefined;
      return autoAddCycle(category, all)?.id;
    };
  }
  return { promote, cycleRule };
}

/** Writes the planned properties that differ from `row`, with one history entry. */
export async function applyIssuePlan(
  ctx: HandlerContext,
  plan: IssuePlan,
  row: IssueRow,
  options: { readonly created: boolean },
): Promise<IssueRow> {
  const { input } = plan;
  if (plan.join !== undefined) await addTeam(ctx, plan.join.projectId, plan.join.teamId);
  const patch: ModelPatch<'Issue'> = {};
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  const set = (
    field: 'cycleId' | 'projectId' | 'projectMilestoneId' | 'parentId',
    name: string,
    value: string | null | undefined,
  ) => {
    if (value === undefined || value === row[field]) return;
    patch[field] = value;
    changes[name] = {
      from: row[field] === null ? null : { id: row[field] },
      to: value === null ? null : { id: value },
    };
  };
  set('cycleId', 'cycle', input.cycleId !== undefined ? input.cycleId : plan.cycleRule?.(row));
  set('projectId', 'project', input.projectId);
  const projectChanged = patch.projectId !== undefined;
  set(
    'projectMilestoneId',
    'milestone',
    input.milestoneId !== undefined ? input.milestoneId : projectChanged ? null : undefined,
  );
  set('parentId', 'parent', input.parentId);
  if (patch.parentId !== undefined) patch.subIssueSortOrder = plan.subIssueSortOrder ?? null;
  if (Object.keys(patch).length === 0) return row;
  const after = await ctx.repo.update('Issue', row.id, patch);
  if (!options.created) {
    await writePlanningHistory(ctx, row, 'updated', changes);
    ctx.emit({ type: 'issue.updated', subject: { type: 'issue', id: row.id }, changes });
  }
  return after;
}
