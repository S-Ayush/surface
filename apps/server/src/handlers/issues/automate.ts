/**
 * `issue.automate` (SPEC-030 §4.3, AC-12, AC-13): what follows from one issue having been closed.
 *
 * - Its parent completes when every live sub-issue is closed and one of them is completed
 *   (`parentAutoComplete`), or is canceled when none of them is completed (`autoCloseParent`).
 * - Its open sub-issues take its closed category (`autoCloseSubIssues`).
 *
 * The setting read is the parent's team's. Everything is re-read under the tree lock and the row
 * locks, so a sub-issue reopened after the job was queued stops it (E-7). Each issue it closes is
 * queued in turn, one level per transaction.
 */
import {
  CLOSED_CATEGORIES,
  comparePositions,
  isStatusCategory,
  issueChangeSet,
  statusSideEffects,
  type StatusCategory,
} from '@surface/domain';
import { issueAutomate } from '@surface/operations';
import { and, asc, eq, inArray, isNull, or } from 'drizzle-orm';
import { issues, teams, workflowStatuses } from '../../db/schema/index.js';
import { handler, type HandlerContext } from '../../executor/context.js';
import { writePlanningHistory } from '../../issues/planning-history.js';
import { refreshSourceOpen } from '../../issues/relations.js';
import { lockIssueTree } from './planning.js';
import { issueTeamOf } from './shared.js';

type Ctx = Pick<
  HandlerContext,
  'tx' | 'repo' | 'actor' | 'now' | 'emit' | 'enqueueIssueAutomation'
>;

const liveIssue = and(isNull(issues.deletedAt), isNull(issues.archivedAt));

async function close(
  ctx: Ctx,
  issueId: string,
  target: 'completed' | 'canceled',
): Promise<boolean> {
  const [issue] = await ctx.tx
    .select()
    .from(issues)
    .where(and(eq(issues.id, issueId), liveIssue));
  if (issue === undefined) return false;
  const statuses = await ctx.tx
    .select()
    .from(workflowStatuses)
    .where(eq(workflowStatuses.teamId, issue.teamId));
  const from = statuses.find((s) => s.id === issue.statusId)?.category;
  if (from === undefined || !isStatusCategory(from) || CLOSED_CATEGORIES.has(from)) return false;
  // Only its team takes an issue out of Triage (SPEC-042 §5), never a cascade.
  if (from === 'triage') return false;
  const status = statuses
    .filter((s) => s.category === target)
    .sort((a, b) => comparePositions(a.position, b.position))[0];
  // A team without a status of that category has nothing to move to.
  if (status === undefined) return false;
  const stamps = statusSideEffects<Date>(from, target, ctx.now(), issue);
  const changes = issueChangeSet(issue, { ...issue, statusId: status.id });
  const row = await ctx.repo.update('Issue', issue.id, {
    statusId: status.id,
    startedAt: stamps.startedAt,
    completedAt: stamps.completedAt,
    canceledAt: stamps.canceledAt,
  });
  await writePlanningHistory(ctx, row, 'updated', changes);
  ctx.emit({ type: 'issue.updated', subject: { type: 'issue', id: issue.id }, changes });
  await refreshSourceOpen(ctx, issue.id);
  await ctx.enqueueIssueAutomation(issue.id);
  return true;
}

async function categoriesOf(ctx: Ctx, parentId: string): Promise<StatusCategory[]> {
  const rows = await ctx.tx
    .select({ category: workflowStatuses.category })
    .from(issues)
    .innerJoin(workflowStatuses, eq(workflowStatuses.id, issues.statusId))
    .where(and(eq(issues.parentId, parentId), liveIssue));
  return rows.flatMap((row) => (isStatusCategory(row.category) ? [row.category] : []));
}

export default handler(issueAutomate, async (ctx) => {
  const id = issueTeamOf(ctx).id;
  await lockIssueTree(ctx);
  const [seen] = await ctx.tx
    .select({ parentId: issues.parentId })
    .from(issues)
    .where(eq(issues.id, id));
  if (seen === undefined) return { changed: 0 };
  const related = await ctx.tx
    .select({ id: issues.id, teamId: issues.teamId, parentId: issues.parentId })
    .from(issues)
    .where(
      and(
        liveIssue,
        or(
          inArray(issues.id, seen.parentId === null ? [id] : [id, seen.parentId]),
          eq(issues.parentId, id),
          ...(seen.parentId === null ? [] : [eq(issues.parentId, seen.parentId)]),
        ),
      ),
    );
  if (related.length === 0) return { changed: 0 };
  // SPEC-011 §4.8: team rows before issue rows, each set in ascending id.
  const teamRows = await ctx.tx
    .select({
      id: teams.id,
      parentAutoComplete: teams.parentAutoComplete,
      autoCloseParent: teams.autoCloseParent,
      autoCloseSubIssues: teams.autoCloseSubIssues,
    })
    .from(teams)
    .where(inArray(teams.id, [...new Set(related.map((row) => row.teamId))]))
    .orderBy(asc(teams.id))
    .for('share');
  await ctx.tx
    .select({ id: issues.id })
    .from(issues)
    .where(
      inArray(
        issues.id,
        related.map((row) => row.id),
      ),
    )
    .orderBy(asc(issues.id))
    .for('no key update');

  const [self] = await ctx.tx
    .select({ teamId: issues.teamId, category: workflowStatuses.category })
    .from(issues)
    .innerJoin(workflowStatuses, eq(workflowStatuses.id, issues.statusId))
    .where(and(eq(issues.id, id), liveIssue));
  if (self === undefined) return { changed: 0 };
  const category = self.category;
  if (!isStatusCategory(category) || !CLOSED_CATEGORIES.has(category)) return { changed: 0 };
  const settingsOf = (teamId: string | undefined) => teamRows.find((t) => t.id === teamId);

  let changed = 0;
  if (
    (category === 'completed' || category === 'canceled') &&
    settingsOf(self.teamId)?.autoCloseSubIssues === true
  ) {
    const children = related.filter((row) => row.parentId === id).map((row) => row.id);
    for (const child of children.sort()) {
      if (await close(ctx, child, category)) changed += 1;
    }
  }
  const parent = related.find((row) => row.id === seen.parentId);
  if (parent !== undefined) {
    const siblings = await categoriesOf(ctx, parent.id);
    if (siblings.length > 0 && siblings.every((c) => CLOSED_CATEGORIES.has(c))) {
      const settings = settingsOf(parent.teamId);
      const target = siblings.includes('completed')
        ? settings?.parentAutoComplete === true
          ? 'completed'
          : null
        : settings?.autoCloseParent === true
          ? 'canceled'
          : null;
      if (target !== null && (await close(ctx, parent.id, target))) changed += 1;
    }
  }
  return { changed };
});
