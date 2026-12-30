// "Changed since" (SPEC-022 §3.6 item 4, E6, E13; PLAN-022 S23): before an undo is sent, each field
// the entry set is compared with what the store shows now; a field someone else changed is left
// alone for that issue. Pure of React and of the store: it reads through `InverseRead`.
// Labels are compared one by one (they merge), and the manual order by places, never by key
// (SPEC-020 §4.3 item 11): the neighbours are recorded once the forward is confirmed.
import { isStillPlaced, placedNeighbours, type OrderRead, type OrderRow } from '@surface/domain';
import { unmarkedStatus, type InverseRead, type OperationCall } from '@surface/operations';

/** issue id → patch field → the value the forward set. */
export type Expected = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

/** The patch fields that hold one value in a column of the issue row. */
const COLUMNS: Readonly<Record<string, string>> = {
  title: 'title',
  status: 'statusId',
  priority: 'priority',
  assignee: 'assigneeId',
  estimate: 'estimate',
  dueDate: 'dueDate',
  cycle: 'cycleId',
  project: 'projectId',
  milestone: 'projectMilestoneId',
  parent: 'parentId',
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * A value is compared only when it is what the row stores: a number, null, a title or a date, or
 * an id. A human reference ("me", a status name) is not, so it is left out rather than guessed.
 */
function comparable(field: string, value: unknown): boolean {
  if (value === null || typeof value === 'number') return true;
  if (typeof value !== 'string') return false;
  return field === 'title' || field === 'dueDate' ? true : UUID.test(value);
}

const patches = (op: string, input: unknown): readonly Record<string, unknown>[] => {
  if (typeof input !== 'object' || input === null) return [];
  const fields = Object.fromEntries(Object.entries(input));
  if (op === 'issue.update') return [fields];
  if (op !== 'issue.bulkUpdate' || !Array.isArray(fields['updates'])) return [];
  return fields['updates'].flatMap((update: unknown) =>
    typeof update === 'object' && update !== null
      ? [Object.fromEntries(Object.entries(update))]
      : [],
  );
};

/** What the forward sets, per issue, read from its input before it is sent. */
export function expectedAfter(op: string, input: unknown, read: InverseRead): Expected {
  const expected: Record<string, Record<string, unknown>> = {};
  for (const patch of patches(op, input)) {
    const ref = patch['issue'];
    const row = typeof ref === 'string' ? read.get('Issue', ref) : undefined;
    const id = row?.['id'];
    if (typeof id !== 'string') continue;
    const set: Record<string, unknown> = expected[id] ?? {};
    for (const [field, value] of Object.entries(patch)) {
      if (field in COLUMNS && comparable(field, value)) set[field] = value;
      if (field === 'addLabels' || field === 'removeLabels') set[field] = ids(value);
    }
    if (Object.keys(set).length > 0) expected[id] = set;
  }
  const duplicate = duplicateStatus(op, input, read);
  if (duplicate !== undefined) expected[duplicate.id] = { status: duplicate.status };
  return expected;
}

/**
 * The status a `duplicate` relation leaves its issue in: the team's Duplicate status after
 * marking, its default status after unmarking (SPEC-030 AC-7), or the same as before when the
 * issue had already left Duplicate.
 */
function duplicateStatus(
  op: string,
  input: unknown,
  read: InverseRead,
): { readonly id: string; readonly status: string } | undefined {
  if (op !== 'relation.create' && op !== 'relation.delete') return undefined;
  const fields = input as { readonly issue?: unknown; readonly type?: unknown };
  if (fields.type !== 'duplicate' || typeof fields.issue !== 'string') return undefined;
  const row = read.get('Issue', fields.issue);
  const id = row?.['id'];
  if (typeof id !== 'string') return undefined;
  const [first] =
    op === 'relation.create'
      ? [...read.find('WorkflowStatus', { teamId: row?.['teamId'], category: 'duplicate' })].sort(
          (a, b) =>
            String(a['position']).localeCompare(String(b['position']), 'en', { numeric: true }),
        )
      : [];
  const status =
    op === 'relation.create'
      ? first?.['id']
      : row === undefined
        ? undefined
        : (unmarkedStatus(read, row) ?? row['statusId']);
  return typeof status === 'string' ? { id, status } : undefined;
}

const ids = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((v): v is string => typeof v === 'string' && UUID.test(v))
    : [];

const orderRow = (read: InverseRead, id: string): OrderRow | null => {
  const sortOrder = read.get('Issue', id)?.['sortOrder'];
  return typeof sortOrder === 'string' ? { id, sortOrder } : null;
};

const orderRead = (read: InverseRead): OrderRead => ({
  neighbour: (id, direction, skip) => {
    const found = read.neighbour('Issue', id, direction, skip)?.['id'];
    return typeof found === 'string' ? orderRow(read, found) : null;
  },
});

/**
 * Adds where the forward left each issue it moved (`position`), from the store once the server
 * confirmed it. Without a held key there is no order to compare.
 */
export function withPlaces(
  op: string,
  input: unknown,
  expected: Expected,
  read: InverseRead,
): Expected {
  const moved = patches(op, input).flatMap((patch) => {
    if (patch['position'] === undefined || typeof patch['issue'] !== 'string') return [];
    const id = read.get('Issue', patch['issue'])?.['id'];
    return typeof id === 'string' && orderRow(read, id) !== null ? [id] : [];
  });
  if (moved.length === 0) return expected;
  const next: Record<string, Readonly<Record<string, unknown>>> = { ...expected };
  for (const id of moved) {
    next[id] = { ...next[id], position: placedNeighbours(id, moved, orderRead(read)) };
  }
  return next;
}

/** Drops what a label inverse would overwrite; true when someone changed the labels since. */
function narrowLabels(
  next: Record<string, unknown>,
  want: Readonly<Record<string, unknown>>,
  held: readonly string[],
): boolean {
  const added = ids(want['addLabels']);
  const removed = ids(want['removeLabels']);
  const gone = added.some((id) => !held.includes(id));
  const back = removed.some((id) => held.includes(id));
  // A label the change added is gone: its group's earlier label must not replace a newer one.
  const put = gone ? [] : ids(next['addLabels']).filter((id) => !held.includes(id));
  const take = ids(next['removeLabels']).filter((id) => held.includes(id));
  if ('addLabels' in next) {
    if (put.length === 0) delete next['addLabels'];
    else next['addLabels'] = put;
  }
  if ('removeLabels' in next) {
    if (take.length === 0) delete next['removeLabels'];
    else next['removeLabels'] = take;
  }
  return gone || back;
}

export interface Narrowed {
  readonly calls: readonly OperationCall[];
  /** Issues whose inverse had something to apply before the check. */
  readonly total: number;
  /** Issues left entirely as they are because every field was changed since. */
  readonly changed: number;
}

interface Anchors {
  readonly after?: unknown;
  readonly before?: unknown;
}

/**
 * A later issue of the move goes back after the one before it (SPEC-020 §4.3 item 11). When that
 * one stays where someone put it, it must not be followed: its own anchor is used instead, as the
 * server does for a skipped element (SPEC-022 §4.2).
 */
function reanchored(position: Anchors, stayed: ReadonlyMap<string, Anchors>): Anchors | undefined {
  let { after } = position;
  while (typeof after === 'string' && stayed.has(after)) after = stayed.get(after)?.after;
  if (after === position.after) return position;
  const next = {
    ...(typeof after === 'string' ? { after } : {}),
    ...(position.before === undefined ? {} : { before: position.before }),
  };
  return Object.keys(next).length > 0 ? next : undefined;
}

/** Drops from the inverse each field whose stored value is no longer the one the forward set. */
export function narrowInverse(
  calls: readonly OperationCall[],
  expected: Expected | undefined,
  read: InverseRead | undefined,
): Narrowed {
  if (expected === undefined || read === undefined)
    return { calls, total: countIssues(calls), changed: 0 };
  let total = 0;
  let changed = 0;
  const kept: OperationCall[] = [];
  /** Issues left where they are, with where they would have gone. */
  const stayed = new Map<string, Anchors>();
  const narrow = (patch: Record<string, unknown>): Record<string, unknown> | undefined => {
    const id = patch['issue'];
    const want = typeof id === 'string' ? expected[id] : undefined;
    total += 1;
    if (want === undefined || typeof id !== 'string') return patch;
    const row = read.get('Issue', id);
    // A row this device does not hold is sent without comparing (§4.4).
    if (row === undefined) return patch;
    const next = { ...patch };
    let dropped = false;
    if ('position' in next) {
      const position = reanchored(next['position'] as Anchors, stayed);
      if (position === undefined) {
        delete next['position'];
        dropped = true;
      } else next['position'] = position;
    }
    for (const [field, value] of Object.entries(want)) {
      const column = COLUMNS[field];
      if (column !== undefined && field in next && !Object.is(row[column] ?? null, value)) {
        delete next[field];
        dropped = true;
      }
    }
    if ('addLabels' in want || 'removeLabels' in want) {
      const held = Array.isArray(row['labelIds']) ? ids(row['labelIds']) : [];
      if (narrowLabels(next, want, held)) dropped = true;
    }
    const placed = want['position'];
    if (placed !== undefined && 'position' in next) {
      // `withPlaces` is the only writer of this key.
      const at = placed as Parameters<typeof isStillPlaced>[1];
      if (!isStillPlaced(id, at, (other) => orderRow(read, other))) {
        stayed.set(id, next['position'] as Anchors);
        delete next['position'];
        dropped = true;
      }
    }
    if (Object.keys(next).length <= 1) {
      if (dropped) changed += 1;
      return undefined;
    }
    return next;
  };
  for (const call of calls) {
    if (call.op === 'issue.update' && typeof call.input === 'object' && call.input !== null) {
      const patch = narrow(Object.fromEntries(Object.entries(call.input)));
      if (patch !== undefined) kept.push({ ...call, input: patch });
    } else if (call.op === 'issue.bulkUpdate') {
      const updates = patches(call.op, call.input).flatMap((patch) => narrow(patch) ?? []);
      if (updates.length > 0) kept.push({ ...call, input: { updates } });
    } else if (call.op === 'relation.create' && movesStatus(call.input, expected, read)) {
      // Linking again would set the status over a newer one.
      total += 1;
      changed += 1;
    } else {
      kept.push(call);
    }
  }
  return { calls: kept, total, changed };
}

function movesStatus(input: unknown, expected: Expected, read: InverseRead): boolean {
  const fields = input as { readonly issue?: unknown; readonly type?: unknown };
  if (fields.type !== 'duplicate' || typeof fields.issue !== 'string') return false;
  const row = read.get('Issue', fields.issue);
  const id = row?.['id'];
  const want = typeof id === 'string' ? expected[id]?.['status'] : undefined;
  return want !== undefined && row?.['statusId'] !== want;
}

function countIssues(calls: readonly OperationCall[]): number {
  return calls.reduce((sum, call) => sum + Math.max(patches(call.op, call.input).length, 0), 0);
}

/** The toast for an undo that left some issues alone. `label` is the entry's phrase. */
export function changedSinceMessage(label: string, total: number, changed: number): string {
  if (changed >= total)
    return `Can't undo ${label}: ${total === 1 ? 'it was' : 'they were'} changed since.`;
  const applied = total - changed;
  const phrase = label.replace(
    `of ${String(total)} issues`,
    `of ${String(applied)} of ${String(total)} issues`,
  );
  return `Undo ${phrase}. ${String(changed)} ${changed === 1 ? 'was' : 'were'} changed since, so ${changed === 1 ? 'it was' : 'they were'} left as ${changed === 1 ? 'it is' : 'they are'}.`;
}
