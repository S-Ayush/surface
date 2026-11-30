/**
 * An `IssueSummary` read as the replica row of the same issue (SPEC-021 §5.4 item 8, AC-42): a
 * view's server rows run through `filterIssues`, grouping and ordering with the replica's rows,
 * so each `ISSUE_FILTER_FIELDS` field must read the same from both. `status.category` is not on a
 * row: `summaryCategories` gives the `StatusCategoryOf` that reads it from the summaries' statuses.
 */
import type { IssueFilterRow, StatusCategoryOf } from '@surface/domain';
import type { IssueSummary } from './ops/issue.js';

/** The number of `ENG-42`: what follows the last hyphen (a team key has no hyphen, §4.1). */
function numberOf(identifier: string): number | null {
  const match = /-(\d+)$/.exec(identifier);
  return match?.[1] === undefined ? null : Number(match[1]);
}

/**
 * The fields a filter reads, as the replica's `Issue` row holds them. `labelIds` lists the labels
 * the summary carries: a label deleted before its cascade reaches the issue is left out of both
 * the summary and, by the cascade, the row (SPEC-010 §5).
 */
export function issueFilterRowOfSummary(summary: IssueSummary): IssueFilterRow {
  return {
    teamId: summary.teamId,
    number: numberOf(summary.identifier),
    title: summary.title,
    statusId: summary.status.id,
    priority: summary.priority,
    assigneeId: summary.assignee?.id ?? null,
    creatorId: summary.creator.id,
    labelIds: summary.labels.map((l) => l.id),
    estimate: summary.estimate,
    dueDate: summary.dueDate,
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
    startedAt: summary.startedAt,
    canceledAt: summary.canceledAt,
    completedAt: summary.completedAt,
    archivedAt: summary.archivedAt,
  };
}

/** The category of each status the summaries carry; a status none carries has no category. */
export function summaryCategories(summaries: readonly IssueSummary[]): StatusCategoryOf {
  const byStatus = new Map(summaries.map((s) => [s.status.id, s.status.category]));
  return (statusId) => byStatus.get(statusId);
}
