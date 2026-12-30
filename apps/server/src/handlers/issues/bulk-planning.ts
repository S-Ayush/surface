/**
 * The planning properties of `issue.bulkUpdate` (SPEC-030 §4.1, SPEC-032 §4.2, SPEC-033 §4): the
 * rules of `planning.ts` over rows read once per call. The locks are `planIssueWrite`'s, in its
 * order (order lock, issue tree, projects by id, milestones, cycles), taken before the issue rows;
 * what is read about an issue is read from its locked row. The issue tree and the projects' teams
 * are then kept in memory, so each element sees the elements before it.
 */
import {
  isSourceOpen,
  isStatusCategory,
  jitterFromId,
  keyBetween,
  type StatusCategory,
} from '@surface/domain';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { LOCKS } from '../../db/locks.js';
import {
  cycles,
  issueRelations,
  issues,
  projectMilestones,
  projects,
  projectTeams,
  teams,
  workflowStatuses,
} from '../../db/schema/index.js';
import type { HandlerContext } from '../../executor/context.js';
import type { LockedIssue } from '../../issues/lifecycle.js';
import type { BulkHooks, BulkItem } from './bulk-hooks.js';
import {
  applyIssuePlan,
  assertMilestone,
  assertMilestoneProject,
  assertNoLoop,
  assertParent,
  assertProject,
  decideCycle,
  decideJoin,
  lockIssueTree,
  type IssuePlan,
  type PlanningInput,
} from './planning.js';

/** As far as a chain or a subtree is walked, as in `planning.ts`. */
const MAX_WALK = 64;

const unique = (values: readonly (string | null | undefined)[]): string[] => [
  ...new Set(values.filter((v): v is string => typeof v === 'string')),
];

/** Whether `planIssueWrite` would read anything for this element. */
const needsPlan = (item: BulkItem): boolean =>
  item.statusId !== undefined || Object.values(item.planning ?? {}).some((v) => v !== undefined);

/** The issue tree around the call's parent changes. */
function issueTree() {
  const parentOf = new Map<string, string | null>();
  const childrenOf = new Map<string, Set<string>>();
  const set = (id: string, parent: string | null) => {
    const old = parentOf.get(id);
    if (typeof old === 'string') childrenOf.get(old)?.delete(id);
    parentOf.set(id, parent);
    if (parent === null) return;
    const children = childrenOf.get(parent) ?? new Set<string>();
    childrenOf.set(parent, children.add(id));
  };
  const chain = (id: string): string[] => {
    const out = [id];
    for (let next = parentOf.get(id); typeof next === 'string' && out.length <= MAX_WALK;) {
      out.push(next);
      next = parentOf.get(next);
    }
    return out;
  };
  const height = (id: string, depth = 0): number => {
    let max = depth;
    if (depth >= MAX_WALK) return max;
    for (const child of childrenOf.get(id) ?? []) max = Math.max(max, height(child, depth + 1));
    return max;
  };
  return { set, chain, height };
}

export function bulkPlanning(ctx: HandlerContext): BulkHooks {
  const { tx } = ctx;
  const teamRows = new Map<string, typeof teams.$inferSelect>();
  const cycleRows = new Map<string, (typeof cycles.$inferSelect)[]>();
  const categories = new Map<string, StatusCategory>();
  const firstUnstarted = new Map<string, string>();
  const projectRows = new Map<string, { leadTeamId: string; deletedAt: Date | null }>();
  const taking = new Map<string, { id: string; private: boolean; name: string }[]>();
  const milestones = new Map<string, { projectId: string }>();
  const parents = new Map<
    string,
    { id: string; teamId: string; deletedAt: Date | null; private: boolean }
  >();
  const lastKeys = new Map<string, string>();
  const tree = issueTree();
  const plans = new Map<number, IssuePlan>();
  const statusChanged = new Map<string, StatusCategory>();
  /** The element `plan` answered last, waiting for `accept`. */
  let pending: (() => void) | undefined;

  return {
    async lock(all) {
      const items = all.filter(needsPlan);
      if (items.length === 0) return [];
      const inputs = items.map((i): PlanningInput => i.planning ?? {});
      await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(${LOCKS.issueOrder}::bigint)`);
      if (inputs.some((i) => i.parentId !== undefined)) await lockIssueTree(ctx);

      // SPEC-042 §5: a patch that sets the Triage status shares its team row before the issues.
      const statusIds = unique(items.map((i) => i.statusId));
      if (statusIds.length > 0) {
        const entering = await tx
          .select({ teamId: workflowStatuses.teamId })
          .from(workflowStatuses)
          .where(
            and(inArray(workflowStatuses.id, statusIds), eq(workflowStatuses.category, 'triage')),
          );
        if (entering.length > 0) {
          await tx
            .select({ id: teams.id })
            .from(teams)
            .where(inArray(teams.id, unique(entering.map((s) => s.teamId))))
            .orderBy(asc(teams.id))
            .for('share');
        }
      }

      const projectIds = unique(inputs.map((i) => i.projectId));
      if (projectIds.length > 0) {
        // In ascending id, so two bulk calls never wait for each other in a ring.
        const rows = await tx
          .select({
            id: projects.id,
            leadTeamId: projects.leadTeamId,
            deletedAt: projects.deletedAt,
          })
          .from(projects)
          .where(inArray(projects.id, projectIds))
          .orderBy(asc(projects.id))
          .for('no key update');
        for (const row of rows) projectRows.set(row.id, row);
        const links = await tx
          .select({
            projectId: projectTeams.projectId,
            id: teams.id,
            private: teams.private,
            name: teams.name,
          })
          .from(projectTeams)
          .innerJoin(teams, eq(teams.id, projectTeams.teamId))
          .where(inArray(projectTeams.projectId, projectIds));
        for (const { projectId, ...team } of links) {
          taking.set(projectId, [...(taking.get(projectId) ?? []), team]);
        }
      }

      const milestoneIds = unique(inputs.map((i) => i.milestoneId));
      if (milestoneIds.length > 0) {
        const rows = await tx
          .select({ id: projectMilestones.id, projectId: projectMilestones.projectId })
          .from(projectMilestones)
          .where(inArray(projectMilestones.id, milestoneIds))
          .orderBy(asc(projectMilestones.id))
          .for('share');
        for (const row of rows) milestones.set(row.id, row);
      }

      const teamIds = unique(items.map((i) => i.teamId));
      for (const row of await tx.select().from(teams).where(inArray(teams.id, teamIds))) {
        teamRows.set(row.id, row);
      }
      // A team without cycles takes no cycle locks. With them, they come before the issue rows.
      const cycleTeams = teamIds.filter(
        (id) =>
          teamRows.get(id)?.cyclesEnabled === true ||
          items.some((i) => i.teamId === id && typeof i.planning?.cycleId === 'string'),
      );
      if (cycleTeams.length > 0) {
        const rows = await tx
          .select()
          .from(cycles)
          .where(inArray(cycles.teamId, cycleTeams))
          .orderBy(asc(cycles.id))
          .for('share');
        for (const row of rows) {
          cycleRows.set(row.teamId, [...(cycleRows.get(row.teamId) ?? []), row]);
        }
      }

      const statuses = await tx
        .select({
          id: workflowStatuses.id,
          teamId: workflowStatuses.teamId,
          category: workflowStatuses.category,
        })
        .from(workflowStatuses)
        .where(inArray(workflowStatuses.teamId, teamIds))
        .orderBy(asc(workflowStatuses.position));
      for (const status of statuses) {
        if (!isStatusCategory(status.category)) continue;
        categories.set(status.id, status.category);
        if (status.category === 'unstarted' && !firstUnstarted.has(status.teamId)) {
          firstUnstarted.set(status.teamId, status.id);
        }
      }
      // A cycle may move a Backlog issue on: that status is key-locked with the named ones.
      return unique(
        items
          .filter((i) => typeof i.planning?.cycleId === 'string')
          .map((i) => firstUnstarted.get(i.teamId)),
      );
    },

    async load(items) {
      const moved = items.filter((i) => typeof i.planning?.parentId === 'string');
      const parentIds = unique(moved.map((i) => i.planning?.parentId));
      if (parentIds.length === 0) return;
      const rows = await tx
        .select({
          id: issues.id,
          teamId: issues.teamId,
          deletedAt: issues.deletedAt,
          private: teams.private,
        })
        .from(issues)
        .innerJoin(teams, eq(teams.id, issues.teamId))
        .where(inArray(issues.id, parentIds));
      for (const row of rows) parents.set(row.id, row);

      // Every edge above the parents and the moved issues, and below the moved issues.
      const ids = (values: string[]) => sql`${sql.param(values)}::uuid[]`;
      const own = moved.map((i) => i.issueId);
      const edges = await tx.execute<{ id: string; parent_id: string | null }>(sql`
        WITH RECURSIVE up(id, parent_id, depth) AS (
          SELECT id, parent_id, 0 FROM issues WHERE id = ANY(${ids([...parentIds, ...own])})
          UNION
          SELECT i.id, i.parent_id, up.depth + 1 FROM issues i JOIN up ON i.id = up.parent_id
           WHERE up.depth < ${MAX_WALK}
        ), down(id, parent_id, depth) AS (
          SELECT id, parent_id, 0 FROM issues WHERE id = ANY(${ids(own)})
          UNION
          SELECT i.id, i.parent_id, down.depth + 1 FROM issues i JOIN down ON i.parent_id = down.id
           WHERE down.depth < ${MAX_WALK}
        )
        SELECT id, parent_id FROM up UNION SELECT id, parent_id FROM down`);
      for (const edge of edges.rows) tree.set(edge.id, edge.parent_id);

      const last = await tx.execute<{ parent_id: string; key: string }>(sql`
        SELECT DISTINCT ON (parent_id) parent_id, sub_issue_sort_order AS key
          FROM issues
         WHERE parent_id = ANY(${ids(parentIds)}) AND sub_issue_sort_order IS NOT NULL
         ORDER BY parent_id, sub_issue_sort_order DESC`);
      for (const row of last.rows) lastKeys.set(row.parent_id, row.key);
    },

    plan(item: BulkItem, row: LockedIssue): BulkItem {
      pending = undefined;
      if (!needsPlan(item)) return item;
      const input = item.planning ?? {};
      const team = teamRows.get(item.teamId);
      const accepted: (() => void)[] = [];

      let subIssueSortOrder: string | null | undefined;
      const { parentId, projectId, milestoneId } = input;
      if (parentId === null) {
        subIssueSortOrder = null;
        accepted.push(() => tree.set(item.issueId, null));
      } else if (parentId !== undefined) {
        const parent = parents.get(parentId);
        assertParent(item.teamId, parent);
        assertNoLoop(item.issueId, tree.chain(parentId), tree.height(item.issueId));
        const key = keyBetween(lastKeys.get(parentId) ?? null, null, jitterFromId(item.issueId));
        subIssueSortOrder = key;
        accepted.push(() => {
          tree.set(item.issueId, parentId);
          lastKeys.set(parentId, key);
        });
      }

      let join: IssuePlan['join'];
      if (typeof projectId === 'string') {
        const project = projectRows.get(projectId);
        assertProject(project);
        const members = taking.get(projectId) ?? [];
        if (decideJoin(project, members, team) && team !== undefined) {
          join = { projectId, teamId: item.teamId };
          accepted.push(() => taking.set(projectId, [...members, team]));
        }
      }
      if (typeof milestoneId === 'string') {
        const milestone = milestones.get(milestoneId);
        assertMilestone(milestone);
        assertMilestoneProject(milestone, projectId === undefined ? row.projectId : projectId);
      }

      let statusId: string | undefined;
      let cycleRule: IssuePlan['cycleRule'];
      if (team !== undefined) {
        // Another issue of the team may have loaded them: with cycles off, the rules apply only to
        // an issue whose own input names a cycle, as in `issue.update`.
        const teamCycles =
          team.cyclesEnabled || typeof input.cycleId === 'string'
            ? (cycleRows.get(item.teamId) ?? [])
            : [];
        const category = categories.get(item.statusId ?? row.statusId);
        const decision = decideCycle({
          input,
          team,
          teamCycles,
          category,
          previousCategory: categories.get(row.statusId),
        });
        if (decision.promote) statusId = firstUnstarted.get(item.teamId);
        cycleRule = decision.cycleRule;
      }

      const plan: IssuePlan = { input, cycleRule, subIssueSortOrder, join };
      pending = () => {
        plans.set(item.index, plan);
        for (const apply of accepted) apply();
      };
      return statusId === undefined
        ? item
        : { ...item, statusId, input: { ...item.input, statusId } };
    },

    accept() {
      pending?.();
      pending = undefined;
    },

    async written(item, row, check) {
      if (check.changes.statusId !== undefined) {
        const category = categories.get(row.statusId);
        if (category !== undefined) statusChanged.set(item.issueId, category);
      }
      const plan = plans.get(item.index);
      if (plan !== undefined) await applyIssuePlan(ctx, plan, row, { created: false });
    },

    async finish() {
      if (statusChanged.size === 0) return;
      const ids = [...statusChanged.keys()];
      // `refreshSourceOpen` for every issue at once. A locked, editable issue is live.
      const relations = await tx
        .select({
          id: issueRelations.id,
          sourceId: issueRelations.sourceId,
          sourceOpen: issueRelations.sourceOpen,
        })
        .from(issueRelations)
        .where(and(inArray(issueRelations.sourceId, ids), eq(issueRelations.type, 'blocks')))
        .orderBy(asc(issueRelations.id));
      for (const open of [true, false]) {
        const stale = relations.filter((relation) => {
          const category = statusChanged.get(relation.sourceId);
          if (category === undefined) return false;
          const now = isSourceOpen({ category, archivedAt: null, deletedAt: null });
          return now === open && relation.sourceOpen !== open;
        });
        if (stale.length > 0) {
          await ctx.repo.updateWhere(
            'IssueRelation',
            stale.map((r) => r.id),
            { sourceOpen: open },
            { touchUpdatedAt: true },
          );
        }
      }
      await ctx.enqueueIssueAutomations(ids);
    },
  };
}
