// "Changed since" (SPEC-022 §3.6 item 4, E6, E13; PLAN-022 S23): before an undo is sent, each field
// the entry set is compared with what the store shows now; a field someone else changed is left
// alone for that issue. Pure of React and of the store: it reads through `InverseRead`.
// Not covered here: labels (added and removed one by one, they merge) and the manual order
// (compared by places, never by key: S21 and the rest of S23).
import type { InverseRead, OperationCall } from '@surface/operations';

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
    }
    if (Object.keys(set).length > 0) expected[id] = set;
  }
  return expected;
}

export interface Narrowed {
  readonly calls: readonly OperationCall[];
  /** Issues whose inverse had something to apply before the check. */
  readonly total: number;
  /** Issues left entirely as they are because every field was changed since. */
  readonly changed: number;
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
    for (const [field, value] of Object.entries(want)) {
      const column = COLUMNS[field];
      if (column !== undefined && field in next && !Object.is(row[column] ?? null, value)) {
        delete next[field];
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
    } else {
      kept.push(call);
    }
  }
  return { calls: kept, total, changed };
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
