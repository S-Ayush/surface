/**
 * What dropping a card into another cell of the board sends (SPEC-020 §3.6, AC-9; PLAN-020 S20):
 * one `issue.update` with `dropPatch`'s fields, the column and the lane together.
 */
import {
  dropPatch,
  dropPatchInSwimlane,
  isEmptyDrop,
  isPriority,
  type DropIssue,
  type DropLookups,
  type DropResult,
  type ViewState,
} from '@surface/domain';
import type { issueUpdate, InputOf } from '@surface/operations';

export interface BoardCell {
  readonly columnKey: string;
  /** Null on a board without swimlanes. */
  readonly laneKey: string | null;
}

export type DropOutcome =
  | { readonly kind: 'update'; readonly input: InputOf<typeof issueUpdate> }
  | { readonly kind: 'same' }
  | { readonly kind: 'refused'; readonly message: string };

/** The fields a drop changes for one issue, from its own source cell (SPEC-020 §3.6). */
export function resolveDropFields(
  issue: DropIssue,
  state: Pick<ViewState, 'grouping' | 'subGrouping'>,
  from: BoardCell,
  to: BoardCell,
  lookups: DropLookups,
): DropResult {
  return from.laneKey !== null && to.laneKey !== null
    ? dropPatchInSwimlane(
        issue,
        { grouping: state.grouping, fromKey: from.columnKey, toKey: to.columnKey },
        { grouping: state.subGrouping, fromKey: from.laneKey, toKey: to.laneKey },
        lookups,
      )
    : dropPatch(issue, state.grouping, from.columnKey, to.columnKey, lookups);
}

export function resolveDrop(
  issueId: string,
  issue: DropIssue,
  state: Pick<ViewState, 'grouping' | 'subGrouping'>,
  from: BoardCell,
  to: BoardCell,
  lookups: DropLookups,
): DropOutcome {
  const result = resolveDropFields(issue, state, from, to, lookups);
  if (!result.ok) return { kind: 'refused', message: result.message };
  if (isEmptyDrop(result.input)) return { kind: 'same' };
  const { status, assignee, priority, addLabels, removeLabels, project, cycle } = result.input;
  return {
    kind: 'update',
    input: {
      issue: issueId,
      ...(status === undefined ? {} : { status }),
      ...(assignee === undefined ? {} : { assignee }),
      ...(priority !== undefined && isPriority(priority) ? { priority } : {}),
      ...(addLabels === undefined ? {} : { addLabels: [...addLabels] }),
      ...(removeLabels === undefined ? {} : { removeLabels: [...removeLabels] }),
      ...(project === undefined ? {} : { project }),
      ...(cycle === undefined ? {} : { cycle }),
    },
  };
}
