// Pre-state for rows the replica does not hold (SPEC-022 §4.4; PLAN-022 S25). A list that shows
// issues from the server (the archive tabs, later a view's server part and search results)
// registers them here; `inverse` then reads the row the list displays when the store has none. With
// neither, the inverse is `null` and the entry is a barrier. No server read is made to build an
// inverse. Pure of React.
import type { InverseRead } from '@surface/operations';

/** The part of a list row (`IssueSummary`) an inverse reads. */
export interface SummaryRow {
  readonly id: string;
  readonly identifier: string;
  readonly title: string;
  readonly status: { readonly id: string };
  readonly priority: number;
  readonly assignee: { readonly id: string } | null;
  readonly labels: readonly { readonly id: string }[];
  readonly estimate: number | null;
  readonly dueDate: string | null;
  readonly archivedAt: string | null;
  readonly deletedAt: string | null;
  readonly sortOrder?: string;
  readonly teamId?: string;
}

type Source = () => readonly SummaryRow[];

const sources = new Set<Source>();

/** A list registers the rows it shows; call the result when it stops showing them. */
export function registerSummaryRows(source: Source): () => void {
  sources.add(source);
  return () => {
    sources.delete(source);
  };
}

/** The store's row shape for a summary, as the issue inverses read it. */
function toIssueRow(summary: SummaryRow): Record<string, unknown> {
  const number = /-(\d+)$/u.exec(summary.identifier)?.[1];
  return {
    id: summary.id,
    ...(number === undefined ? {} : { number: Number(number) }),
    title: summary.title,
    statusId: summary.status.id,
    priority: summary.priority,
    assigneeId: summary.assignee?.id ?? null,
    labelIds: summary.labels.map((label) => label.id),
    estimate: summary.estimate,
    dueDate: summary.dueDate,
    archivedAt: summary.archivedAt,
    deletedAt: summary.deletedAt,
    ...(summary.sortOrder === undefined ? {} : { sortOrder: summary.sortOrder }),
    ...(summary.teamId === undefined ? {} : { teamId: summary.teamId }),
  };
}

function findSummary(ref: string): SummaryRow | undefined {
  for (const source of sources) {
    const hit = source().find((row) => row.id === ref || row.identifier === ref);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

/** `read`, with an `Issue` the store lacks answered from a registered list. */
export function withSummaryRows(read: InverseRead): InverseRead {
  return {
    find: (model, fields) => read.find(model, fields),
    neighbour: (model, ref, direction, skip) => read.neighbour(model, ref, direction, skip),
    get: (model, ref) => {
      const held = read.get(model, ref);
      if (held !== undefined || model !== 'Issue') return held;
      const summary = findSummary(ref);
      return summary === undefined ? undefined : toIssueRow(summary);
    },
  };
}
