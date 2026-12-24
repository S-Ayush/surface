// What the bulk action bar shows for a selection (SPEC-022 §3.3; PLAN-022 S17). Pure: the labels
// and which actions are on the bar. The keys come from the shortcut registry in `BulkBar.tsx`.

import type { CommandId } from '../../commands/catalog.js';

export type BulkBarActionId =
  'status' | 'priority' | 'assignee' | 'labels' | 'estimate' | 'dueDate' | 'delete' | 'restore';

export interface BulkBarFacts {
  readonly count: number;
  /** §3.2 allows an estimate for these issues (one scale, estimates on). */
  readonly estimate: boolean;
  /** The archive page: Restore, and Delete for archived issues only. */
  readonly archive?: { readonly anyArchived: boolean };
  /** More issues match than the page holds (server-paged lists). */
  readonly moreNotLoaded?: boolean;
}

const issues = (count: number) => (count === 1 ? '1 issue' : `${String(count)} issues`);

/** The toolbar's name: "Bulk actions for 12 issues". */
export const barLabel = (count: number) => `Bulk actions for ${issues(count)}`;

/** "12 selected", or "50 selected · more not loaded". */
export const barSummary = (facts: Pick<BulkBarFacts, 'count' | 'moreNotLoaded'>) =>
  `${String(facts.count)} selected${facts.moreNotLoaded === true ? ' · more not loaded' : ''}`;

/** The actions, in order. Nothing is selected: the bar is not shown at all. */
export function barActions(facts: BulkBarFacts): BulkBarActionId[] {
  if (facts.count === 0) return [];
  if (facts.archive !== undefined) {
    return facts.archive.anyArchived ? ['restore', 'delete'] : ['restore'];
  }
  return [
    'status',
    'priority',
    'assignee',
    'labels',
    ...(facts.estimate ? (['estimate'] as const) : []),
    'dueDate',
    'delete',
  ];
}

export const BAR_LABELS: Readonly<Record<BulkBarActionId, string>> = {
  status: 'Status',
  priority: 'Priority',
  assignee: 'Assignee',
  labels: 'Labels',
  estimate: 'Estimate',
  dueDate: 'Due date',
  delete: 'Delete',
  restore: 'Restore',
};

/** The command whose key each action shows; Restore is the archive page's (S16). */
export const BAR_COMMANDS: Readonly<Record<BulkBarActionId, CommandId>> = {
  status: 'issue:status',
  priority: 'issue:priority',
  assignee: 'issue:assignee',
  labels: 'issue:labels',
  estimate: 'issue:estimate',
  dueDate: 'issue:due-date',
  delete: 'issue:delete',
  restore: 'issue:restore',
};
