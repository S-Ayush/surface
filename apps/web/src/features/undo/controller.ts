// The undo controller (SPEC-022 §3.6, §4.3; PLAN-022 S22): records undoable actions as entries,
// and runs undo and redo. Pure of React. The store tells it of every dispatch of an operation that
// declares `inverse` (`SyncStore.setActionRecorder`), before its optimistic effect shows, with the
// store as it was (`read`): so each action is recorded once, with its pre-state. An action sent
// in chunks is recorded once by its sender (`beginAction`) and dispatches its chunks `unrecorded`.
import { uuidv7 } from '@surface/domain';
import type { AnyOperation, InverseRead, OperationCall } from '@surface/operations';
import type {
  ActionRecorder,
  DispatchOptions,
  MutationOutcome,
  RecordedAction,
} from '@surface/sync-client';
import { changedSinceMessage, expectedAfter, narrowInverse, withPlaces } from './changed-since.js';
import { actionLabel } from './labels.js';
import { withSummaryRows } from './summary-rows.js';
import { UndoStack, type ForwardAction, type UndoEntry } from './stack.js';

/** What the controller needs of the store (`SyncStore` has it). */
export interface UndoSender {
  /** Present on the real store: the changed-since check reads through it. */
  readView?(): InverseRead;
  dispatch(op: AnyOperation, input: unknown, options?: DispatchOptions): Promise<MutationOutcome>;
}

/** Redo reads the store again to recompute the inverse. */
export interface UndoStore extends UndoSender {
  readView(): InverseRead;
}

export interface UndoDeps {
  readonly stack?: UndoStack;
  /** Looks an operation up by name. */
  readonly operation: (name: string) => AnyOperation | undefined;
  /** The route path now, without the query. */
  readonly page: () => string;
  /** A toast and a polite announcement. */
  readonly say: (message: string, tone?: 'neutral' | 'danger') => void;
  /** Closes what else names issues the stack knows, when a resync empties it. */
  readonly onReset?: () => void;
  readonly newId?: () => string;
}

/** Operations whose input holds the elements of one action, split into calls of at most 250. */
const CHUNKED: Readonly<Record<string, 'updates' | 'issues'>> = {
  'issue.bulkUpdate': 'updates',
  'issue.bulkDelete': 'issues',
  'issue.bulkRestore': 'issues',
};
const CHUNK = 250;

/** The calls that send `forward` again, chunked like the action was. */
export function forwardCalls(forward: ForwardAction): OperationCall[] {
  const key = CHUNKED[forward.op.name];
  const input = forward.input;
  if (key === undefined || typeof input !== 'object' || input === null) {
    return [{ op: forward.op.name, input }];
  }
  const list: unknown = (input as Record<string, unknown>)[key];
  if (!Array.isArray(list)) return [{ op: forward.op.name, input }];
  const calls: OperationCall[] = [];
  for (let at = 0; at < list.length; at += CHUNK) {
    calls.push({ op: forward.op.name, input: { ...input, [key]: list.slice(at, at + CHUNK) } });
  }
  return calls;
}

/** The handle of a recorded action. */
export interface UndoRecord extends RecordedAction {
  /** Only these elements (as the input named them) were accepted: the entry keeps their part. */
  narrow(accepted: readonly string[]): void;
}

type Parsed = { readonly data: unknown } | undefined;

/** The list of a chunked operation's input, when it has one. */
function listOf(op: string, input: unknown): { key: string; list: unknown[] } | undefined {
  const key = CHUNKED[op];
  if (key === undefined || typeof input !== 'object' || input === null) return undefined;
  const list: unknown = (input as Record<string, unknown>)[key];
  return Array.isArray(list) ? { key, list } : undefined;
}

/**
 * The whole action's input, checked. A selection is larger than one call may be, so it is checked
 * in the chunks it is sent in; `inverse` then sees it whole, to keep the manual order (SPEC-020
 * §4.3 item 11).
 */
function parseAction(op: AnyOperation, input: unknown): Parsed {
  const held = listOf(op.name, input);
  if (held === undefined || held.list.length <= CHUNK) {
    const parsed = op.input.safeParse(input);
    return parsed.success ? { data: parsed.data } : undefined;
  }
  const all: unknown[] = [];
  let data: unknown;
  for (let at = 0; at < held.list.length; at += CHUNK) {
    const parsed = op.input.safeParse({
      ...(input as object),
      [held.key]: held.list.slice(at, at + CHUNK),
    });
    if (!parsed.success) return undefined;
    data = parsed.data;
    all.push(...(listOf(op.name, parsed.data)?.list ?? []));
  }
  return { data: { ...(data as object), [held.key]: all } };
}

/**
 * A read that keeps what it answered, so the inverse of a part of the action can be built later
 * from the same pre-state. Rows are copied: the store's own change as the action applies.
 */
function remembering(read: InverseRead): InverseRead {
  const seen = new Map<string, unknown>();
  const once = <T>(key: unknown[], answer: () => T): T => {
    const name = JSON.stringify(key);
    if (!seen.has(name)) seen.set(name, answer());
    return seen.get(name) as T;
  };
  const copy = <T extends object | undefined>(row: T): T => (row === undefined ? row : { ...row });
  return {
    get: (model, ref) => once(['get', model, ref], () => copy(read.get(model, ref))),
    find: (model, fields) =>
      once(['find', model, fields], () => read.find(model, fields).map(copy)),
    neighbour: (model, ref, direction, skip) =>
      once(['near', model, ref, direction, skip === undefined ? [] : [...skip]], () =>
        copy(read.neighbour(model, ref, direction, skip)),
      ),
  };
}

export type UndoOutcome = 'empty' | 'barrier' | 'failed' | 'changed' | 'done';

export class UndoController {
  readonly stack: UndoStack;
  readonly #deps: UndoDeps;
  #current: (() => InverseRead) | undefined;

  constructor(deps: UndoDeps) {
    this.#deps = deps;
    this.stack = deps.stack ?? new UndoStack();
  }

  /** For `SyncStore.setActionRecorder`: every single dispatch of an undoable operation. */
  readonly recorder: ActionRecorder = {
    begin: (op, input, read) => this.beginAction(op, input, read),
    // After a resync the stack may name what the user can no longer see (SPEC-022 §4.3).
    reset: () => {
      this.stack.clear();
      this.#deps.onReset?.();
    },
  };

  /** How to read the store as it is now, for the order recorded on confirmation. */
  setReader(read: (() => InverseRead) | undefined): void {
    this.#current = read;
  }

  /**
   * Records an action with the whole input before its first chunk is dispatched. An inverse of
   * `[]` (the action changes nothing) adds no entry; `null` adds a barrier. The handle says how
   * the forward ended: a refused or never-queued forward removes its entry.
   */
  beginAction(op: AnyOperation, input: unknown, held: InverseRead): UndoRecord | undefined {
    if (op.inverse === undefined) return undefined;
    const parsed = parseAction(op, input);
    if (parsed === undefined) return undefined;
    const live = withSummaryRows(held);
    const read = listOf(op.name, parsed.data) === undefined ? live : remembering(live);
    // The order's neighbours of every issue, while the store is still as it was: a narrower
    // inverse asks for some the whole one did not.
    for (const element of listOf(op.name, parsed.data)?.list ?? []) {
      const ref = (element as { issue?: unknown }).issue;
      if (op.name !== 'issue.bulkUpdate' || typeof ref !== 'string') continue;
      const id = read.get('Issue', ref)?.['id'];
      if (typeof id !== 'string') continue;
      read.neighbour('Issue', id, 'prev', new Set());
      read.neighbour('Issue', id, 'next', new Set());
    }
    const inverse = this.#inverseOf(op, parsed.data, read);
    if (inverse !== null && inverse.length === 0) return undefined;
    const label = actionLabel(op.name, parsed.data, read);
    const restoring = op.name === 'issue.restore' || op.name === 'issue.bulkRestore';
    const barrierFor = (name: string) =>
      restoring
        ? `${name} (Surface archives issues automatically only)`
        : `${name} (it wasn't loaded here)`;
    const entry: UndoEntry = {
      id: (this.#deps.newId ?? (() => crypto.randomUUID()))(),
      label,
      page: this.#deps.page(),
      forward: { op, input: parsed.data },
      inverse,
      expect: expectedAfter(op.name, parsed.data, read),
      ...(inverse === null ? { barrier: barrierFor(label) } : {}),
      state: 'pending',
    };
    this.stack.push(entry);
    return {
      narrow: (accepted) => {
        const found = this.stack.find(entry.id);
        if (found === undefined) return;
        const whole = listOf(op.name, found.entry.forward.input);
        if (whole === undefined) return;
        const kept = new Set(accepted);
        const list = whole.list.filter((element) => {
          const ref =
            typeof element === 'string' ? element : (element as { issue?: unknown }).issue;
          return typeof ref === 'string' && kept.has(ref);
        });
        if (list.length === whole.list.length) return;
        const part = { ...(found.entry.forward.input as object), [whole.key]: list };
        found.entry.forward = { op, input: part };
        // Already undone: its calls have gone; only what Redo sends changes.
        if (found.side === 'redo') return;
        const back = list.length === 0 ? [] : this.#inverseOf(op, part, read);
        if (back !== null && back.length === 0) {
          this.stack.remove(entry.id);
          return;
        }
        found.entry.inverse = back;
        found.entry.label = actionLabel(op.name, part, read);
        if (back === null) found.entry.barrier = barrierFor(found.entry.label);
      },
      settle: (outcome) => {
        // Refused, never queued or withdrawn: nothing was done, so there is nothing to take back.
        if (outcome?.status !== 'confirmed') {
          this.stack.remove(entry.id);
          return;
        }
        const current = this.stack.find(entry.id)?.entry;
        if (current === undefined) return;
        this.#confirmed(current);
      },
    };
  }

  /** The forward is in the replica: where it left what it moved is recorded (§3.6 item 4). */
  #confirmed(entry: UndoEntry): void {
    entry.state = 'confirmed';
    const now = this.#current?.();
    if (now === undefined || entry.expect === undefined) return;
    const { op, input } = entry.forward;
    entry.expect = withPlaces(op.name, input, entry.expect, withSummaryRows(now));
  }

  #inverseOf(op: AnyOperation, input: unknown, read: InverseRead): readonly OperationCall[] | null {
    try {
      return op.inverse?.(input, read) ?? null;
    } catch {
      return null;
    }
  }

  /** The newest entry on the undo side, for the page question and the command's title. */
  nextUndo = (): UndoEntry | undefined => this.stack.peekUndo();
  nextRedo = (): UndoEntry | undefined => this.stack.peekRedo();

  /** `Mod+Z`: takes the newest entry back. A barrier says why it can't and is dropped (§3.6 item 7). */
  undo(store: UndoSender): UndoOutcome {
    const entry = this.stack.popUndo();
    return entry === undefined ? 'empty' : this.#undoEntry(entry, store);
  }

  /**
   * A toast's Undo (E41): on the newest entry it is `Mod+Z`; on an older one it takes back only
   * that entry and leaves the newer entries and the redo side alone. 'empty' when it is no longer
   * on the stack (already undone, or the action was refused).
   */
  undoEntry(id: string, store: UndoSender): UndoOutcome {
    const entry = this.stack.takeUndo(id);
    return entry === undefined ? 'empty' : this.#undoEntry(entry, store);
  }

  /** The id of the newest entry, for a sender that shows a toast right after dispatching. */
  newestId = (): string | undefined => this.stack.peekUndo()?.id;

  #undoEntry(entry: UndoEntry, store: UndoSender): UndoOutcome {
    if (entry.inverse === null) {
      this.#deps.say(`Can't undo: ${entry.barrier ?? entry.label}.`, 'danger');
      return 'barrier';
    }
    // A duplicate's status changes on the server only, so before its answer there is nothing to
    // compare with.
    const unanswered = entry.state === 'pending' && entry.forward.op.name === 'relation.create';
    const narrowed = narrowInverse(
      entry.inverse.map((call) => this.#withFreshId(call)),
      unanswered ? undefined : entry.expect,
      store.readView?.(),
    );
    const calls = narrowed.calls;
    if (calls.length === 0 && narrowed.changed > 0) {
      // Everything was changed since: nothing to send, and nothing to redo (E13).
      this.#deps.say(changedSinceMessage(entry.label, narrowed.total, narrowed.changed), 'danger');
      return 'changed';
    }
    const sent = this.#send(store, calls);
    if (sent === undefined) {
      // Nothing was queued: the entry stays where it was.
      this.stack.pushUndo(entry);
      return 'failed';
    }
    // Redoing a relation whose status was left alone would set that status over someone's (E13).
    const statusKept = narrowed.changed > 0 && entry.forward.op.name.startsWith('relation.');
    // An attachment removal is redone by deleting what the undo created (E46).
    if (!statusKept) {
      this.stack.pushRedo({ ...entry, forward: this.#redoForward(entry, calls) });
    }
    if (statusKept) {
      this.#deps.say(`Undo ${entry.label}. The status was changed since, so it was left as it is.`);
      this.#watchRefused(sent, 'Undo', entry.label);
    } else if (narrowed.changed > 0) {
      this.#deps.say(changedSinceMessage(entry.label, narrowed.total, narrowed.changed));
      this.#watchRefused(sent, 'Undo', entry.label);
    } else {
      this.#say('Undo', entry.label, sent);
    }
    return 'done';
  }

  /** `Mod+Shift+Z`: sends the forward again, without the delete dialog (D10), and recomputes the inverse. */
  redo(store: UndoStore): UndoOutcome {
    const entry = this.stack.popRedo();
    if (entry === undefined) return 'empty';
    const { forward } = entry;
    const inverse = forward.inverse ?? this.#inverseOf(forward.op, forward.input, store.readView());
    const sent = this.#send(store, forwardCalls(forward));
    if (sent === undefined) {
      this.stack.pushRedo(entry);
      return 'failed';
    }
    const next: UndoEntry = {
      ...entry,
      inverse,
      expect: expectedAfter(forward.op.name, forward.input, store.readView()),
      state: 'pending',
    };
    if (inverse === null) {
      this.stack.pushUndo({ ...next, barrier: `${entry.label} (it wasn't loaded here)` });
    } else if (inverse.length > 0) {
      this.stack.pushUndo(next);
      void Promise.all(sent.outcomes).then(
        (results) => {
          if (results.every((r) => r.status !== 'confirmed')) this.stack.remove(next.id);
          else this.#confirmed(next);
        },
        () => {
          this.stack.remove(next.id);
        },
      );
    }
    this.#say('Redo', entry.label, sent);
    return 'done';
  }

  #withFreshId(call: OperationCall): OperationCall {
    if (call.freshId === undefined) return call;
    const input = typeof call.input === 'object' && call.input !== null ? call.input : {};
    // `freshId` stays on the call: redo finds the created row by it (`#redoForward`).
    return { ...call, input: { ...input, [call.freshId]: uuidv7() } };
  }

  /** Redo of a call that created a row deletes that row, not the original (E46). */
  #redoForward(entry: UndoEntry, calls: readonly OperationCall[]): ForwardAction {
    // A batch of creates was undone by deleting it: redo restores the same issues.
    if (entry.forward.op.name === 'issue.bulkCreate') {
      const restore = this.#deps.operation('issue.bulkRestore');
      const { ids } = entry.forward.input as { readonly ids?: readonly string[] };
      if (restore !== undefined && ids !== undefined) {
        // The deleted rows aren't held after the undo, so the way back is named here.
        return {
          op: restore,
          input: { issues: [...ids] },
          inverse: [{ op: 'issue.bulkDelete', input: { issues: [...ids] } }],
        };
      }
    }
    const inverse = entry.inverse ?? [];
    const creating = inverse.find(
      (call) => call.freshId !== undefined && call.op.startsWith('attachment.'),
    );
    const created = calls.find(
      (call) => call.freshId !== undefined && call.op.startsWith('attachment.'),
    );
    const op = this.#deps.operation('attachment.delete');
    if (creating === undefined || created === undefined || op === undefined) return entry.forward;
    const id = (created.input as Record<string, unknown>)[created.freshId ?? 'id'];
    return { op, input: { attachment: id } };
  }

  /** Dispatches each call, unrecorded, in order. Undefined when the store did not take one. */
  #send(
    store: UndoSender,
    calls: readonly OperationCall[],
  ): { readonly outcomes: Promise<MutationOutcome>[]; readonly dropped: string[] } | undefined {
    const outcomes: Promise<MutationOutcome>[] = [];
    const dropped: string[] = [];
    for (const call of calls) {
      const op = this.#deps.operation(call.op);
      if (op === undefined) return undefined;
      const read = op.refit === undefined ? undefined : store.readView?.();
      const fitted = read === undefined ? undefined : op.refit?.(call.input, read);
      dropped.push(...(fitted?.dropped ?? []));
      const input = fitted === undefined ? call.input : fitted.input;
      try {
        // A refusal is said here, with what couldn't be undone, not by the shell's toast too.
        outcomes.push(
          store.dispatch(op, input, { unrecorded: true, reportRejection: () => false }),
        );
      } catch (error) {
        this.#deps.say(
          error instanceof Error && error.message !== ''
            ? error.message
            : "Couldn't undo that. Try again.",
          'danger',
        );
        return undefined;
      }
    }
    return { outcomes, dropped };
  }

  /** The toast comes at once (the change shows at once); refused parts follow with the answer. */
  #say(
    verb: 'Undo' | 'Redo',
    label: string,
    sent: { readonly outcomes: Promise<MutationOutcome>[]; readonly dropped: string[] },
  ): void {
    const left = sent.dropped.length === 0 ? '' : ` Dropped: ${sent.dropped.join(', ')}.`;
    this.#deps.say(`${verb} ${label}.${left}`);
    this.#watchRefused(sent, verb, label);
  }

  /** A refused call is named with the server's reason; skipped parts with their count (§3.6 item 5). */
  #watchRefused(
    sent: { readonly outcomes: Promise<MutationOutcome>[] },
    verb: 'Undo' | 'Redo',
    label: string,
  ): void {
    const done = verb === 'Undo' ? 'undone' : 'redone';
    void Promise.all(sent.outcomes).then(
      (results) => {
        const refused = results.find((result) => result.status === 'rejected');
        if (refused?.status === 'rejected') {
          this.#deps.say(
            `Couldn't ${verb.toLowerCase()} ${label}. ${refused.error.message}`,
            'danger',
          );
          return;
        }
        const skipped = results.flatMap((result) =>
          result.status === 'confirmed' ? (result.skipped ?? []) : [],
        );
        const [first] = skipped;
        if (first === undefined) return;
        this.#deps.say(
          skipped.length === 1
            ? `1 issue couldn't be ${done}: ${first.message}`
            : `${String(skipped.length)} issues couldn't be ${done}.`,
          'danger',
        );
      },
      () => undefined,
    );
  }
}
