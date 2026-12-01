/**
 * A deterministic model of Postgres's four row-lock modes (PLAN-021 S5), to show that two
 * transactions' lock sequences can't deadlock in any interleaving. `files-bytes-model.ts` merges
 * the modes into two and can't tell `FOR KEY SHARE` from `FOR NO KEY UPDATE`; this one doesn't.
 *
 * **What the model is.** Each transaction is a list of lock steps (resource, mode), run in order.
 * It holds every lock it took until it takes its last step, and then commits and releases them all
 * at once. A step can run only if no other transaction holds a conflicting mode on that resource.
 * A transaction never conflicts with itself, so a lock on a row it already holds is free, and a
 * stronger mode on a row it holds is an upgrade that waits for the others like any request. The
 * model runs every interleaving (a depth-first search over the transactions' positions) and
 * reports every wait and every state where nothing can move and someone is not finished: a
 * deadlock, with its cycle.
 *
 * **What it covers.** Row locks held until commit, the conflict table below, waits and cycles
 * between two or more transactions.
 *
 * **What it does not cover.** (1) Queueing: Postgres queues waiters, and a request that is
 * compatible with every holder may still wait behind an earlier waiter (or, for row locks, may
 * jump it); the model has no queue, so a deadlock that needs a queue's order is not found, and
 * neither is a wait that exists only because of it. (2) Locks nobody asked for in a step: the
 * ones a foreign key check, a unique index conflict, `INSERT` or `DELETE` take. A sequence has to
 * list them (an `UPDATE` or `DELETE` of a row is `UPDATE`; the key check of an insert is `KEY
 * SHARE`). (3) Advisory locks (`LOCKS.sync`, the order lock), table locks, and the lock-wait
 * timeout. (4) What a waiter does once it wakes: in READ COMMITTED it re-reads the row (a
 * deleted row evaluates to nothing), which the model does not show. So the model proves the lock
 * pairs and their order, not Postgres's behaviour.
 */

/** Postgres's four row-level lock modes (`SELECT ... FOR <mode>`), weakest first. */
export const LOCK_MODES = ['KEY SHARE', 'SHARE', 'NO KEY UPDATE', 'UPDATE'] as const;
export type LockMode = (typeof LOCK_MODES)[number];

/**
 * The conflict table of the PostgreSQL manual, "Row-Level Locks" (explicit locking, table 13.3),
 * written out: for each mode, every mode it conflicts with, as a fixed list.
 *
 * | held \ requested | KEY SHARE | SHARE | NO KEY UPDATE | UPDATE |
 * | KEY SHARE        |           |       |               |   X    |
 * | SHARE            |           |       |       X       |   X    |
 * | NO KEY UPDATE    |           |   X   |       X       |   X    |
 * | UPDATE           |     X     |   X   |       X       |   X    |
 */
export const ROW_LOCK_CONFLICTS: Readonly<Record<LockMode, readonly LockMode[]>> = {
  'KEY SHARE': ['UPDATE'],
  SHARE: ['NO KEY UPDATE', 'UPDATE'],
  'NO KEY UPDATE': ['SHARE', 'NO KEY UPDATE', 'UPDATE'],
  UPDATE: ['KEY SHARE', 'SHARE', 'NO KEY UPDATE', 'UPDATE'],
};

/** Whether a request for `requested` waits for a holder of `held`. */
export function conflicts(held: LockMode, requested: LockMode): boolean {
  return ROW_LOCK_CONFLICTS[held].includes(requested);
}

/** One lock a transaction takes: the row (any stable name) and the mode. */
export interface LockStep {
  readonly resource: string;
  readonly mode: LockMode;
}

export type LockSequence = readonly LockStep[];

/** A wait seen in some interleaving: who waits for whom, on which row, in which modes. */
export interface Wait {
  readonly waiter: number;
  readonly holder: number;
  readonly resource: string;
  readonly requested: LockMode;
  readonly held: LockMode;
}

/** A state where no transaction can move and one is not finished. */
export interface Deadlock {
  /** How many steps each transaction had taken. */
  readonly positions: readonly number[];
  readonly waits: readonly Wait[];
  /** Transactions on a cycle of waits, in cycle order. */
  readonly cycle: readonly number[];
}

export interface Exploration {
  /** The distinct states (position vectors) reached. */
  readonly states: number;
  /** Every distinct wait, in any interleaving: `waiter` waits for `holder`. */
  readonly waits: readonly Wait[];
  readonly deadlocks: readonly Deadlock[];
}

/** What `holder` holds at `position`: every step it has taken, unless it finished (committed). */
function heldBy(sequence: LockSequence, position: number): readonly LockStep[] {
  return position >= sequence.length ? [] : sequence.slice(0, position);
}

/** The waits that keep transaction `index` from taking its next step; empty when it can go. */
function blockers(
  sequences: readonly LockSequence[],
  positions: readonly number[],
  index: number,
): Wait[] {
  const sequence = sequences[index];
  const at = positions[index];
  const step = sequence?.[at ?? 0];
  if (sequence === undefined || at === undefined || step === undefined) return [];
  const out: Wait[] = [];
  sequences.forEach((other, j) => {
    if (j === index) return;
    for (const held of heldBy(other, positions[j] ?? 0)) {
      if (held.resource === step.resource && conflicts(held.mode, step.mode)) {
        out.push({
          waiter: index,
          holder: j,
          resource: step.resource,
          requested: step.mode,
          held: held.mode,
        });
      }
    }
  });
  return out;
}

/** A cycle in the wait-for graph of `waits`, or `[]`. */
function findCycle(waits: readonly Wait[]): number[] {
  const next = new Map<number, number[]>();
  for (const w of waits) next.set(w.waiter, [...(next.get(w.waiter) ?? []), w.holder]);
  const visit = (node: number, path: number[]): number[] => {
    const at = path.indexOf(node);
    if (at >= 0) return path.slice(at);
    for (const to of next.get(node) ?? []) {
      const found = visit(to, [...path, node]);
      if (found.length > 0) return found;
    }
    return [];
  };
  for (const start of next.keys()) {
    const found = visit(start, []);
    if (found.length > 0) return found;
  }
  return [];
}

const waitKey = (w: Wait) =>
  `${String(w.waiter)}>${String(w.holder)}:${w.resource}:${w.requested}/${w.held}`;

/** Runs every interleaving of `sequences` (two or more transactions). */
export function explore(sequences: readonly LockSequence[]): Exploration {
  const seen = new Set<string>();
  const waits = new Map<string, Wait>();
  const deadlocks: Deadlock[] = [];
  const stack: number[][] = [sequences.map(() => 0)];
  while (stack.length > 0) {
    const positions = stack.pop();
    if (positions === undefined) break;
    const key = positions.join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    const unfinished = sequences.flatMap((s, i) => ((positions[i] ?? 0) < s.length ? [i] : []));
    if (unfinished.length === 0) continue;
    const stuck: Wait[] = [];
    let moved = false;
    for (const i of unfinished) {
      const blocked = blockers(sequences, positions, i);
      for (const w of blocked) waits.set(waitKey(w), w);
      if (blocked.length > 0) {
        stuck.push(...blocked);
        continue;
      }
      moved = true;
      stack.push(positions.map((p, j) => (j === i ? p + 1 : p)));
    }
    if (!moved) deadlocks.push({ positions, waits: stuck, cycle: findCycle(stuck) });
  }
  return { states: seen.size, waits: [...waits.values()], deadlocks };
}

/** Whether transaction `a` and `b`'s sequences ever wait for each other (a conflict exists). */
export function everWait(a: LockSequence, b: LockSequence): boolean {
  return explore([a, b]).waits.length > 0;
}
