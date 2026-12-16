/**
 * What a move to another team does to an issue's own properties (SPEC-031 §4). Pure: the preview
 * and the move both call it under the same facts, so the preview lists exactly what is dropped.
 */
import { comparePositions } from './workflow.js';
import { isValidEstimate, type EstimateConfig } from './estimate.js';
import type { StatusCategory } from './status-category.js';

export interface MoveStatus {
  readonly id: string;
  readonly name: string;
  readonly category: StatusCategory;
  readonly position: string;
}

export interface MoveLabel {
  readonly id: string;
  readonly name: string;
  /** Null for a workspace label. */
  readonly teamId: string | null;
  /** The name of the label's group, if it is in one. */
  readonly group: string | null;
}

export interface MoveFacts {
  readonly status: MoveStatus;
  readonly labels: readonly MoveLabel[];
  readonly estimate: number | null;
  readonly target: {
    readonly statuses: readonly MoveStatus[];
    readonly defaultStatusId: string | null;
    readonly labels: readonly MoveLabel[];
    readonly estimate: EstimateConfig;
  };
}

export interface MovePlan {
  readonly status: MoveStatus;
  readonly labelIds: readonly string[];
  readonly droppedLabels: readonly string[];
  readonly estimate: number | null;
}

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

export function planIssueMove(facts: MoveFacts): MovePlan | undefined {
  const statuses = [...facts.target.statuses].sort((a, b) =>
    comparePositions(a.position, b.position),
  );
  const inCategory = statuses.filter((s) => s.category === facts.status.category);
  const status =
    inCategory.find((s) => same(s.name, facts.status.name)) ??
    inCategory[0] ??
    statuses.find((s) => s.id === facts.target.defaultStatusId) ??
    statuses[0];
  if (status === undefined) return undefined;

  const labelIds: string[] = [];
  const droppedLabels: string[] = [];
  for (const label of facts.labels) {
    if (label.teamId === null) {
      labelIds.push(label.id);
      continue;
    }
    const match = facts.target.labels.find(
      (candidate) =>
        same(candidate.name, label.name) &&
        (candidate.group === null || label.group === null
          ? candidate.group === label.group
          : same(candidate.group, label.group)),
    );
    if (match === undefined) droppedLabels.push(label.name);
    else if (!labelIds.includes(match.id)) labelIds.push(match.id);
  }

  return {
    status,
    labelIds,
    droppedLabels,
    estimate: isValidEstimate(facts.target.estimate, facts.estimate) ? facts.estimate : null,
  };
}
