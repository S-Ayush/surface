/**
 * `issue.list`, `issue.count` and `issue.groupBy` (SPEC-011 §6.1) over `issueListModel`. With
 * `team`, only that team's issues, and status and label names in the filter resolve within it.
 */
import { showsTriage, type Filter, type RefEntity } from '@surface/domain';
import { issueCount, issueGroupBy, issueList, ISSUE_GROUP_LIMIT } from '@surface/operations';
import { and, eq } from 'drizzle-orm';
import { workflowStatuses } from '../../db/schema/index.js';
import { handler, type HandlerContext } from '../../executor/context.js';
import { visibleTo } from '../../executor/list.js';
import { resolved } from '../teams/shared.js';
import { issueOutputsWithoutReactions } from './access.js';
import { issueListHidingTriageModel, issueListModel } from './list-model.js';

interface Scoped {
  readonly filter?: Filter | undefined;
  /** SPEC-021 §5.4 item 7: ANDed after `filter` and visibility by `executor/list.ts`, never instead. */
  readonly scopeFilter?: Filter | undefined;
  readonly scopeTeam?: RefEntity | undefined;
}

/**
 * The input's filter narrowed to `team`, and the team names resolve within. `scope` (only
 * `issue.list` and `issue.count` take it) passes through untouched: it is its own filter.
 */
export function scoped(
  ctx: HandlerContext,
  input: { team?: string | undefined; filter?: Filter | undefined; scope?: Filter | undefined },
): Scoped {
  if (input.team === undefined) return { filter: input.filter, scopeFilter: input.scope };
  const team = resolved(ctx.refs['team'], 'team');
  const inTeam: Filter = { field: 'team', op: 'eq', value: team.id };
  return {
    filter: input.filter === undefined ? inTeam : { and: [inTeam, input.filter] },
    scopeFilter: input.scope,
    scopeTeam: team,
  };
}

/** The model these filters read: Triage issues are in it only when they ask (SPEC-042 §4.6). */
export async function listModel(
  ctx: HandlerContext,
  input: { includeTriage?: boolean | undefined },
  { filter, scopeFilter, scopeTeam }: Scoped,
): Promise<typeof issueListModel> {
  if (input.includeTriage === true) return issueListModel;
  if (filter === undefined && scopeFilter === undefined) return issueListHidingTriageModel;
  // A category names Triage by itself; a status by name or id needs the Triage statuses.
  if (showsTriage(filter, []) || showsTriage(scopeFilter, [])) return issueListModel;
  const statuses = await ctx.tx
    .select({
      id: workflowStatuses.id,
      name: workflowStatuses.name,
      category: workflowStatuses.category,
    })
    .from(workflowStatuses)
    .where(
      and(
        eq(workflowStatuses.category, 'triage'),
        scopeTeam === undefined ? undefined : eq(workflowStatuses.teamId, scopeTeam.id),
        visibleTo(ctx.actor, workflowStatuses.syncGroups, workflowStatuses.teamId),
      ),
    );
  return showsTriage(filter, statuses) || showsTriage(scopeFilter, statuses)
    ? issueListModel
    : issueListHidingTriageModel;
}

export const listHandler = handler(issueList, async (ctx, input) => {
  const filters = scoped(ctx, input);
  const page = await ctx.query.list(await listModel(ctx, input, filters), {
    ...input,
    ...filters,
    withTotal: input.withTotal ?? false,
  });
  // Summaries are the full output minus the fields only `IssueOutput` has; the executor's output
  // schema strips those, so one builder serves both. Summaries have no reactions, so none are read.
  return { ...page, nodes: await issueOutputsWithoutReactions(ctx, page.nodes) };
});

export const countHandler = handler(issueCount, async (ctx, input) => {
  const filters = scoped(ctx, input);
  const model = await listModel(ctx, input, filters);
  return { count: await ctx.query.count(model, { ...input, ...filters }) };
});

/** What a group with no key is called (§6.1). */
const NONE_NAMES: Readonly<Record<string, string>> = {
  assignee: 'No assignee',
  label: 'No label',
};

export const groupByHandler = handler(issueGroupBy, async (ctx, input) => {
  const filters = scoped(ctx, input);
  const groups = await ctx.query.groupBy(await listModel(ctx, input, filters), {
    ...input,
    ...filters,
    groupBy: input.by,
    limit: ISSUE_GROUP_LIMIT,
  });
  return {
    groups: groups.map((g) => ({
      key: g.key,
      name: g.key === null ? (NONE_NAMES[input.by] ?? g.label) : g.label,
      count: g.count,
    })),
  };
});
