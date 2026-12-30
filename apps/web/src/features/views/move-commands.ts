/**
 * Moving issues by drag, key and command (SPEC-020 §3.6, §3.7; SPEC-022 §3.4; PLAN-020 S20, S21).
 * A layout gives the cells it shows; everything here decides what a move sends, dispatches it and
 * says what happened.
 */
import {
  blockPositions,
  isPriority,
  positionFor,
  type DropLookups,
  type GroupRef,
  type MovePosition,
  type ViewState,
  namedStatusKey,
  type StatusCategory,
} from '@surface/domain';
import { Issue, Team } from '@surface/domain/model';
import { issueUpdate, type InputOf } from '@surface/operations';
import type { SyncStore } from '@surface/sync-client';
import { toast } from '@surface/ui';
import { useCommand } from '../../shortcuts/ShortcutProvider.js';
import { targetedIds, targetedKind } from '../context-menu/command-target.js';
import { announce } from '../issues/announcer.js';
import { BULK_CHUNK_SIZE, BULK_MAX_ISSUES, BULK_TOO_MANY } from '../issues/bulk-chunks.js';
import { dispatchChunks, type BulkPatch, type BulkStore } from '../issues/bulk-dispatch.js';
import type { IssueUpdateInput } from '../issues/issue-pickers.js';
import type { ListScope } from '../issues/list-model.js';
import { readGroupLookups } from '../issues/view-groups.js';
import { resolveDropFields, type BoardCell } from './drop-resolve.js';
import { movedMessage, planSelectionMove } from './selection-move.js';

export const ORDER_BY_MANUAL = 'Order by Manual to move issues.';
export const DROP_NEEDS_MANUAL = 'Order by Manual to move issues within a group.';
export const GROUP_THE_BOARD = 'Group the board to move cards between columns.';
export const ONE_AT_A_TIME = 'Move one issue at a time.';

export interface MoveItem {
  readonly id: string;
  readonly identifier: string;
  readonly from: BoardCell;
}

export interface MoveRequest {
  /** The moved issues in view order. */
  readonly items: readonly MoveItem[];
  readonly to: BoardCell;
  /** The destination cell's issue ids, in view order. */
  readonly rows: readonly string[];
  /** Rows above the drop line; null when the move names no place. */
  readonly line: number | null;
  /** "In Progress": what is announced. */
  readonly destination: string;
  /** A keyboard or hidden-column move changes the column only: each issue keeps its lane. */
  readonly keepLane?: boolean;
}

export const isManual = (state: Pick<ViewState, 'ordering'>): boolean =>
  state.ordering.field === 'manual';

export const sameCell = (a: BoardCell, b: BoardCell): boolean =>
  a.columnKey === b.columnKey && a.laneKey === b.laneKey;

/** Whether placing the moved issues at the line leaves the cell's order as it is. */
export function unchanged(
  rows: readonly string[],
  line: number,
  moved: ReadonlySet<string>,
): boolean {
  const rest = rows.filter((id) => !moved.has(id));
  const at = rows.slice(0, line).filter((id) => !moved.has(id)).length;
  const next = [...rest.slice(0, at), ...rows.filter((id) => moved.has(id)), ...rest.slice(at)];
  return (
    rows.filter((id) => moved.has(id)).length === moved.size &&
    next.every((id, index) => id === rows[index])
  );
}

export interface ItemCell {
  readonly cell: BoardCell;
  readonly rows: readonly { readonly id: string; readonly identifier: string }[];
}

/**
 * The selected issues in view order, collapsed groups and lanes included (SPEC-020 AC-31). An issue
 * shown twice moves from its first copy, except `lead`: the grabbed or focused row says its own.
 */
export function selectionItems(
  cells: Iterable<ItemCell>,
  selected: ReadonlySet<string>,
  lead?: MoveItem,
): MoveItem[] {
  const found = new Map<string, MoveItem>();
  for (const { cell, rows } of cells) {
    for (const row of rows) {
      if (!selected.has(row.id) || found.has(row.id)) continue;
      found.set(
        row.id,
        lead?.id === row.id ? lead : { id: row.id, identifier: row.identifier, from: cell },
      );
    }
  }
  return [...found.values()];
}

/** Says why and returns true when a selection is too large to move (E17). */
export function tooMany(size: number): boolean {
  if (size <= BULK_MAX_ISSUES) return false;
  say(BULK_TOO_MANY);
  return true;
}

export type MoveDirection = 'up' | 'down' | 'top' | 'bottom' | 'left' | 'right';

/** The cells a layout shows, for the keyboard moves. */
export interface MoveCells {
  /** Visible columns, left to right. */
  readonly columns: readonly { readonly key: string; readonly name: string }[];
  readonly rows: (cell: BoardCell) => readonly string[];
}

/** Where `Alt` + an arrow takes the issue; null at an edge, where nothing happens (§3.7). */
export function keyboardTarget(
  direction: MoveDirection,
  cells: MoveCells,
  from: BoardCell,
  issueId: string,
): Omit<MoveRequest, 'items'> | null {
  const here = cells.columns.findIndex((column) => column.key === from.columnKey);
  if (here < 0) return null;
  if (direction === 'left' || direction === 'right') {
    const column = cells.columns[here + (direction === 'left' ? -1 : 1)];
    if (column === undefined) return null;
    return {
      to: { columnKey: column.key, laneKey: from.laneKey },
      // The top of the whole column is the top of every lane in it.
      rows: cells.rows({ columnKey: column.key, laneKey: null }),
      line: 0,
      destination: column.name,
      keepLane: true,
    };
  }
  const rows = cells.rows(from);
  const at = rows.indexOf(issueId);
  if (at < 0) return null;
  const line = { up: at - 1, down: at + 2, top: 0, bottom: rows.length }[direction];
  if (line < 0 || line > rows.length || unchanged(rows, line, new Set([issueId]))) return null;
  return { to: from, rows, line, destination: cells.columns[here]?.name ?? '' };
}

export function moveLookups(store: SyncStore, scope: ListScope): DropLookups {
  return {
    ...readGroupLookups(store.pool, scope),
    privateTeamIds: new Set(
      store.pool
        .all(Team)
        .filter((team) => team.private)
        .map((team) => team.id),
    ),
  };
}

export interface MoveEnv {
  readonly ready: SyncStore;
  /** The store that records single edits for undo. */
  readonly store: {
    dispatch(op: typeof issueUpdate, input: InputOf<typeof issueUpdate>): Promise<unknown>;
  };
  readonly scope: ListScope;
  readonly state: ViewState;
}

export function say(message: string): void {
  toast({ message });
  announce(message);
}

function dropIssue(env: MoveEnv, item: MoveItem) {
  const issue = env.ready.pool.get(Issue, item.id);
  // Deleted while it was being moved (E20).
  if (issue === undefined || issue.deletedAt !== null || issue.archivedAt !== null) return null;
  return {
    teamId: issue.teamId,
    statusId: issue.statusId,
    assigneeId: issue.assigneeId,
    priority: issue.priority,
    labelIds: issue.labelIds,
    identifier: item.identifier,
  };
}

/** Sends a move. Returns whether anything was sent. */
export function runMove(env: MoveEnv, request: MoveRequest): boolean {
  const manual = isManual(env.state);
  const line = manual ? request.line : null;
  const moved = request.items.map((item) => item.id);
  const anchors = line === null ? null : positionFor(request.rows, line, moved);
  const targetOf = (item: MoveItem): BoardCell =>
    request.keepLane === true
      ? { columnKey: request.to.columnKey, laneKey: item.from.laneKey }
      : request.to;
  const stays = request.items.every((item) => sameCell(item.from, targetOf(item)));
  if (!manual && stays) {
    say(DROP_NEEDS_MANUAL);
    return false;
  }
  // Dropped where it already is: nothing to send.
  if (stays && line !== null && unchanged(request.rows, line, new Set(moved))) return false;
  const lookups = moveLookups(env.ready, env.scope);
  const [first, ...rest] = request.items;
  if (first === undefined) return false;

  if (rest.length === 0) {
    const issue = dropIssue(env, first);
    if (issue === null) {
      say(`${first.identifier} was deleted. Nothing was moved.`);
      return false;
    }
    const result = resolveDropFields(issue, env.state, first.from, targetOf(first), lookups);
    if (!result.ok) {
      say(result.message);
      return false;
    }
    const position: MovePosition | undefined =
      anchors === null || (anchors.up === null && anchors.down === null)
        ? undefined
        : {
            ...(anchors.up === null ? {} : { after: anchors.up }),
            ...(anchors.down === null ? {} : { before: anchors.down }),
          };
    const { status, assignee, priority, addLabels, removeLabels, project, cycle } = result.input;
    const input: InputOf<typeof issueUpdate> = {
      issue: first.id,
      ...(status === undefined ? {} : { status }),
      ...(assignee === undefined ? {} : { assignee }),
      ...(priority !== undefined && isPriority(priority) ? { priority } : {}),
      ...(addLabels === undefined ? {} : { addLabels: [...addLabels] }),
      ...(removeLabels === undefined ? {} : { removeLabels: [...removeLabels] }),
      ...(project === undefined ? {} : { project }),
      ...(cycle === undefined ? {} : { cycle }),
      ...(position === undefined ? {} : { position }),
    };
    if (Object.keys(input).length === 1) return false;
    const failed = () => {
      say('The issue could not be moved. Try again.');
    };
    try {
      env.store.dispatch(issueUpdate, input).then(undefined, failed);
    } catch (error) {
      if (error instanceof Error) say(error.message);
      else failed();
      return false;
    }
    const others = request.rows.filter((id) => id !== first.id);
    const place =
      anchors === null
        ? ''
        : `, position ${String(anchors.down === null ? others.length + 1 : others.indexOf(anchors.down) + 1)} of ${String(others.length + 1)}`;
    announce(`Moved ${first.identifier} to ${request.destination}${place}`);
    return true;
  }

  const deleted: { identifier: string; message: string }[] = [];
  const items = request.items.flatMap((item) => {
    const issue = dropIssue(env, item);
    if (issue === null) {
      deleted.push({
        identifier: item.identifier,
        message: `${item.identifier} was deleted.`,
      });
      return [];
    }
    return [{ id: item.id, issue, from: item.from, to: targetOf(item) }];
  });
  const plan = planSelectionMove({
    items,
    state: env.state,
    to: request.to,
    lookups,
    anchors,
  });
  if (plan.kind === 'refused') {
    say(plan.message);
    return false;
  }
  if (plan.kind === 'nothing') {
    const reasons = [...new Set([...plan.refused, ...deleted].map((entry) => entry.message))].join(
      ' ',
    );
    if (reasons !== '') say(reasons);
    return false;
  }
  const bulk: BulkStore = env.ready;
  const sent = dispatchChunks(bulk, plan.chunks, {
    onOutcome: (outcome) => {
      // The server's own skips say why too (E29).
      const skipped = outcome.skipped.map((line) => ({
        identifier: line.issue,
        message: line.message,
      }));
      const left = [...plan.refused, ...deleted];
      // An issue already where it was sent is not one that "wasn't moved".
      say(movedMessage(outcome.changed, plan.moved + left.length, [...left, ...skipped]));
    },
  });
  if ('refused' in sent) {
    say(sent.refused);
    return false;
  }
  announce(`Moving ${String(plan.moved)} issues to ${request.destination}`);
  return true;
}

export interface MoveCommandOptions {
  readonly manual: boolean;
  /** The focused issue with the cell it is focused in. */
  readonly focused: () => MoveItem | undefined;
  /** The selection in view order; empty when nothing is selected. */
  readonly selected: () => readonly MoveItem[];
  readonly selectionSize: number;
  readonly cells: () => MoveCells;
  readonly run: (request: MoveRequest) => void;
  /** False where the layout takes no moves. */
  readonly enabled?: boolean;
}

function moveBy(options: MoveCommandOptions, direction: MoveDirection): void {
  const focused = options.focused();
  const alone = targetsOneCard();
  if (alone && !isTargeted(focused)) return;
  const selected = alone ? [] : options.selected();
  const block = direction === 'left' || direction === 'right';
  if (block && !alone && tooMany(options.selectionSize)) return;
  const items = block && selected.length > 0 ? selected : focused === undefined ? [] : [focused];
  const lead = items.find((item) => item.id === focused?.id) ?? items[0];
  if (lead === undefined) return;
  const target = keyboardTarget(direction, options.cells(), lead.from, lead.id);
  if (target !== null) options.run({ ...target, items });
}

/**
 * A menu opened on one issue moves that issue, whatever else is selected (SPEC-022 D8). A key
 * carries no target, and a selection's menu targets `issues`: both move the selection.
 */
const targetsOneCard = (): boolean => targetedKind() === 'issue';
const isTargeted = (item: MoveItem | undefined): boolean =>
  item !== undefined && item.id === targetedIds('issue')?.[0];

/** `Alt+↑`/`↓`, to top and bottom, and their `Mod+K` rows (SPEC-020 §3.7, §3.12). */
export function useMoveCommands(options: MoveCommandOptions): void {
  const { manual, selectionSize, enabled = true } = options;
  const within = {
    when: () =>
      enabled &&
      manual &&
      (targetsOneCard() ? isTargeted(options.focused()) : selectionSize <= 1) &&
      options.focused() !== undefined,
    reason: () => {
      // On a group header there is no issue to say anything about.
      if (!enabled || options.focused() === undefined) return undefined;
      return manual ? ONE_AT_A_TIME : ORDER_BY_MANUAL;
    },
  };
  useCommand('issue:move-up', () => moveBy(options, 'up'), within);
  useCommand('issue:move-down', () => moveBy(options, 'down'), within);
  useCommand('issue:move-top', () => moveBy(options, 'top'), within);
  useCommand('issue:move-bottom', () => moveBy(options, 'bottom'), within);
}

/** `Alt+←`/`→`, on a board only: with no list handler the keys stay the browser's. */
export function useColumnMoveCommands(options: MoveCommandOptions & { grouped: boolean }): void {
  const within = {
    when: () => options.grouped && (!targetsOneCard() || isTargeted(options.focused())),
    reason: () => (options.grouped ? undefined : GROUP_THE_BOARD),
  };
  useCommand('board:move-left', () => moveBy(options, 'left'), within);
  useCommand('board:move-right', () => moveBy(options, 'right'), within);
}

/**
 * A manually ordered board puts issues whose column changes by picker or command at the top of
 * the new one (SPEC-020 §3.7, D4, D16). The board says here how to work that out while shown.
 */
export interface TopMoves {
  readonly one: (input: IssueUpdateInput) => MovePosition | undefined;
  /** The selection as a block, in dispatch chunks; null when the change moves nothing. */
  readonly block: (patches: readonly BulkPatch[]) => BulkPatch[][] | null;
}

let topMoves: TopMoves | null = null;

export function setTopMoves(next: TopMoves): () => void {
  topMoves = next;
  return () => {
    if (topMoves === next) topMoves = null;
  };
}

export function withTopPosition(input: IssueUpdateInput): IssueUpdateInput {
  if (input.position !== undefined) return input;
  const position = topMoves?.one(input);
  return position === undefined ? input : { ...input, position };
}

export const topBlockOf = (patches: readonly BulkPatch[]): BulkPatch[][] | null =>
  topMoves?.block(patches) ?? null;

export interface TopColumn {
  readonly key: string;
  readonly ref: GroupRef;
  /** The column's issues in view order, every lane. */
  readonly ids: readonly string[];
}

export interface TopContext {
  readonly grouping: ViewState['grouping'];
  readonly columns: readonly TopColumn[];
  /**
   * The status a change sends: an id, or across teams a name, which is the status of that name in
   * the issue's own team.
   */
  readonly statusOf: (
    status: string,
    issueId: string,
  ) => { readonly name: string; readonly category: StatusCategory } | undefined;
}

type GroupedChange = Pick<
  IssueUpdateInput,
  'issue' | 'status' | 'priority' | 'assignee' | 'project' | 'cycle'
>;

/** The column a change of the grouped property lands in; none for labels (§3.7). */
export function columnOfChange(change: GroupedChange, top: TopContext): TopColumn | undefined {
  const { issue, status, priority, assignee, project, cycle } = change;
  const own = status === undefined ? undefined : top.statusOf(status, issue);
  return top.columns.find(({ ref }) => {
    switch (ref.type) {
      case 'status':
        return status === ref.status.id;
      case 'namedStatus':
        // The combined column holds every team's status of this name and category.
        return (
          own !== undefined &&
          namedStatusKey(own.category, own.name) ===
            namedStatusKey(ref.status.category, ref.status.name)
        );
      case 'statusType':
        // Every status of the category is in the column, not only its first.
        return own?.category === ref.category;
      case 'priority':
        return priority === ref.priority;
      case 'assignee':
        return assignee !== undefined && assignee === (ref.user?.id ?? null);
      case 'project':
        return project !== undefined && project === (ref.project?.id ?? null);
      case 'cycle':
        return cycle !== undefined && cycle === (ref.cycle?.id ?? null);
      case 'none':
      case 'label':
      case 'labelGroup':
      case 'team':
      case 'parent':
        return false;
    }
  });
}

export function topPosition(input: IssueUpdateInput, top: TopContext): MovePosition | undefined {
  const column = columnOfChange(input, top);
  // Already there: the property doesn't change, so neither does the place.
  if (column === undefined || column.ids.includes(input.issue)) return undefined;
  const { down } = positionFor(column.ids, 0, [input.issue]);
  return down === null ? undefined : { before: down };
}

/** `selected` is in view order. The patches are what the picker built: the issues that change. */
export function topBlock(
  patches: readonly BulkPatch[],
  selected: readonly string[],
  top: TopContext,
): BulkPatch[][] | null {
  const [first] = patches;
  const column = first === undefined ? undefined : columnOfChange(first, top);
  const byIssue = new Map(patches.map((patch) => [patch.issue, patch]));
  if (column === undefined || selected.length < 2) return null;
  if (patches.some((patch) => !selected.includes(patch.issue))) return null;
  // Every issue already has the value: nothing moves (SPEC-020 §3.7).
  if (selected.every((id) => column.ids.includes(id))) return null;
  const { down } = positionFor(column.ids, 0, selected);
  return blockPositions(selected, { up: null, down }, BULK_CHUNK_SIZE)
    .map((chunk) =>
      chunk.patches.flatMap(({ id, position }): BulkPatch[] => {
        const patch = byIssue.get(id);
        if (patch === undefined && position === null) return [];
        return [{ ...(patch ?? { issue: id }), ...(position === null ? {} : { position }) }];
      }),
    )
    .filter((chunk) => chunk.length > 0);
}
