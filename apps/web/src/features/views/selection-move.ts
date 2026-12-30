// Moving a whole selection to another cell of the board (SPEC-022 §3.6, AC-36, E38, E39; PLAN-022
// S19). Pure. Each issue gets its own patch from `dropPatch` with its own source cell; issues the
// move can't take are left out and named (D28); on a manually ordered board the accepted issues
// land as one block (`blockPositions`), so no patch names an issue of an earlier chunk.
import {
  blockPositions,
  isPriority,
  type DropIssue,
  type DropLookups,
  type MoveAnchors,
  type ViewState,
} from '@surface/domain';
import { BULK_CHUNK_SIZE, BULK_MAX_ISSUES, BULK_TOO_MANY, chunk } from '../issues/bulk-chunks.js';
import type { BulkPatch } from '../issues/bulk-dispatch.js';
import { resolveDropFields, type BoardCell } from './drop-resolve.js';

export interface SelectionMoveItem {
  readonly id: string;
  readonly issue: DropIssue;
  /** The cell this issue is dragged from (its own group, not the dragged card's). */
  readonly from: BoardCell;
  /** Where this issue goes, when it isn't the move's `to`: its own lane (SPEC-020 §3.7). */
  readonly to?: BoardCell;
}

export interface RefusedMove {
  readonly identifier: string;
  readonly message: string;
}

export interface SelectionMoveRequest {
  /** The selection in view order. */
  readonly items: readonly SelectionMoveItem[];
  readonly state: Pick<ViewState, 'grouping' | 'subGrouping'>;
  readonly to: BoardCell;
  readonly lookups: DropLookups;
  /** Set on a manually ordered board: the nearest unselected rows around the drop line. */
  readonly anchors?: MoveAnchors | null;
}

export type SelectionMovePlan =
  /** Over the limit: nothing is sent (E17). */
  | { readonly kind: 'refused'; readonly message: string }
  /** Nothing to send: every issue was refused or already there (the drop snaps back, E38). */
  | { readonly kind: 'nothing'; readonly refused: readonly RefusedMove[] }
  | {
      readonly kind: 'send';
      /** In dispatch order: reverse view order for a block with no anchor below. */
      readonly chunks: readonly (readonly BulkPatch[])[];
      readonly moved: number;
      readonly total: number;
      readonly refused: readonly RefusedMove[];
    };

// `issue.bulkUpdate` has no project or cycle field, so a selection can't be dropped on those.
const NO_BULK_GROUPING = "Moving several issues to a project or cycle isn't available yet.";

type Fields = Omit<BulkPatch, 'issue' | 'position'>;

function fieldsOf(input: {
  readonly status?: string;
  readonly assignee?: string | null;
  readonly priority?: number;
  readonly addLabels?: readonly string[];
  readonly removeLabels?: readonly string[];
}): Fields {
  const { status, assignee, priority, addLabels, removeLabels } = input;
  return {
    ...(status === undefined ? {} : { status }),
    ...(assignee === undefined ? {} : { assignee }),
    ...(priority !== undefined && isPriority(priority) ? { priority } : {}),
    ...(addLabels === undefined ? {} : { addLabels: [...addLabels] }),
    ...(removeLabels === undefined ? {} : { removeLabels: [...removeLabels] }),
  };
}

export function planSelectionMove(request: SelectionMoveRequest): SelectionMovePlan {
  const { items, state, to, lookups } = request;
  if (items.length > BULK_MAX_ISSUES) return { kind: 'refused', message: BULK_TOO_MANY };
  const refused: RefusedMove[] = [];
  const accepted: { readonly id: string; readonly fields: Fields }[] = [];
  for (const item of items) {
    const result = resolveDropFields(item.issue, state, item.from, item.to ?? to, lookups);
    if (!result.ok) {
      refused.push({ identifier: item.issue.identifier, message: result.message });
    } else if (result.input.project !== undefined || result.input.cycle !== undefined) {
      refused.push({ identifier: item.issue.identifier, message: NO_BULK_GROUPING });
    } else {
      accepted.push({ id: item.id, fields: fieldsOf(result.input) });
    }
  }
  const fieldsById = new Map(accepted.map((entry) => [entry.id, entry.fields]));
  const patchOf = (id: string, position: BulkPatch['position']): BulkPatch | null => {
    const fields = fieldsById.get(id) ?? {};
    if (Object.keys(fields).length === 0 && position === undefined) return null;
    return { issue: id, ...fields, ...(position === undefined ? {} : { position }) };
  };
  const compact = (patches: readonly (BulkPatch | null)[]): BulkPatch[] =>
    patches.filter((patch): patch is BulkPatch => patch !== null);

  let chunks: BulkPatch[][];
  if (request.anchors === undefined || request.anchors === null) {
    chunks = chunk(compact(accepted.map((entry) => patchOf(entry.id, undefined))));
  } else {
    const block = blockPositions(
      accepted.map((entry) => entry.id),
      request.anchors,
      BULK_CHUNK_SIZE,
    );
    chunks = block.map((part) =>
      compact(part.patches.map((entry) => patchOf(entry.id, entry.position ?? undefined))),
    );
  }
  chunks = chunks.filter((part) => part.length > 0);
  const moved = chunks.reduce((sum, part) => sum + part.length, 0);
  if (moved === 0) return { kind: 'nothing', refused };
  return { kind: 'send', chunks, moved, total: items.length, refused };
}

/**
 * "Moved 10 of 12 issues. 2 weren't moved: DES has no Started status." (D28). One reason is said
 * once however many issues share it. `moved` is what the server confirmed, which can be fewer than
 * the plan sent.
 */
export function movedMessage(
  moved: number,
  total: number,
  refused: readonly RefusedMove[],
): string {
  const noun = total === 1 ? 'issue' : 'issues';
  const head = moved === total ? `Moved ${total} ${noun}` : `Moved ${moved} of ${total} ${noun}`;
  if (refused.length === 0) return `${head}.`;
  const reasons = [...new Set(refused.map((entry) => entry.message))].join(' ');
  const left = refused.length === 1 ? "1 wasn't moved" : `${refused.length} weren't moved`;
  return `${head}. ${left}: ${reasons}`;
}
