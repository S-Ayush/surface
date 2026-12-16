/**
 * What a label's page lists and where it lives (SPEC-021 §3.13, AC-29; PLAN-021 S21).
 */
import type { Filter } from '@surface/domain';

export interface LabelPageLabel {
  readonly id: string;
  readonly isGroup: boolean;
  readonly parentId: string | null;
}

/** The label itself, or a group's labels. */
export function labelPageFilter(label: LabelPageLabel, labels: readonly LabelPageLabel[]): Filter {
  const ids = label.isGroup
    ? labels
        .filter((other) => other.parentId === label.id)
        .map((other) => other.id)
        .sort()
    : [label.id];
  return { field: 'labels', op: 'in', value: ids.length === 0 ? [label.id] : ids };
}

export function labelPath(id: string, teamKey: string | null): string {
  return teamKey === null ? `/label/${id}` : `/team/${teamKey}/label/${id}`;
}
