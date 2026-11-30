/**
 * Cross-tab locks on the replica (SPEC-002 E5). A bootstrap holds the lock
 * exclusively and a warm start holds it shared, so a tab never reads a replica
 * that another tab is still writing, and two tabs never both bootstrap.
 *
 * Web Locks exist only in secure contexts (HTTPS or localhost). On a plain
 * HTTP origin tabs start unlocked: the generation fence still keeps the
 * replica consistent, but two tabs starting together may both bootstrap, and
 * the first then stops persisting rows (it keeps working from memory).
 */
export type LockMode = 'shared' | 'exclusive';

/** The part of the Web Locks `LockManager` used here. */
export interface ReplicaLocks {
  /**
   * With `ifAvailable`, the callback gets `null` instead of waiting when the
   * lock is taken. Otherwise it gets the lock (any non-null value).
   */
  request<T>(
    name: string,
    options: { mode: LockMode; signal?: AbortSignal; ifAvailable?: boolean },
    callback: (lock: unknown) => Promise<T>,
  ): Promise<T>;
  /**
   * The part of `navigator.locks.query()` used to read who holds what: its snapshot's `held` list,
   * one entry per holder (SPEC-021 §5.4 item 4). Optional: a double without it is "unknown".
   */
  query?(): Promise<{ readonly held?: readonly HeldLock[] }>;
}

/** One holder in a `query()` snapshot. */
export interface HeldLock {
  readonly name?: string;
  readonly mode?: LockMode;
}

/** `navigator.locks`, or `undefined` where Web Locks are unavailable. */
export function webLocks(): ReplicaLocks | undefined {
  const nav: { readonly locks?: ReplicaLocks } | undefined = globalThis.navigator;
  return nav?.locks;
}

export function replicaLockName(replica: string): string {
  return `${replica}:replica`;
}

/** Name of the lock a tab holds while it owns a mutation queue (PLAN-002 S8). */
export function queueLockName(replica: string, clientId: string): string {
  return `${replica}:queue:${clientId}`;
}

/**
 * The lock of team `teamId`'s rows in a replica (SPEC-011 §5.7 `surface-team:<id>`, scoped to
 * the replica like the other locks): every tab that follows the team holds it shared, and
 * removing the team's rows takes it exclusively with `ifAvailable`.
 */
export function teamLockName(replica: string, teamId: string): string {
  return `${replica}:team:${teamId}`;
}

/**
 * The lock of an issue's content in a replica (SPEC-011 §5.4 `surface-content:<issueId>`, scoped
 * to the replica like the team lock, D12): a tab holds it shared while the issue is open, and
 * eviction takes it exclusively with `ifAvailable`, skipping the issue when it is held.
 */
export function contentLockName(replica: string, issueId: string): string {
  return `${replica}:content:${issueId}`;
}

/**
 * Hold `name` shared until the returned function is called. Resolves once granted. The release
 * resolves once the lock is let go: locks are released asynchronously, so a request made right
 * after `release()`, without awaiting it, would still find this tab holding the lock.
 */
export function holdShared(
  locks: ReplicaLocks,
  name: string,
  signal?: AbortSignal,
): Promise<() => Promise<void>> {
  return new Promise((resolve, reject) => {
    let done: () => void = () => undefined;
    const held = new Promise<void>((resolveHeld) => {
      done = resolveHeld;
    });
    // `signal` gives up a request still waiting (the store closed); a granted lock is let go
    // through the release.
    const request = locks.request(name, { mode: 'shared', signal }, () => {
      resolve(() => {
        done();
        return released;
      });
      return held;
    });
    const released = request.then(
      () => undefined,
      () => undefined,
    );
    request.catch((error: unknown) =>
      reject(error instanceof Error ? error : new Error(String(error))),
    );
  });
}

/**
 * Take `name` if no one holds it, and keep it until the returned function is
 * called. `undefined` when another tab holds it.
 */
export function tryHold(locks: ReplicaLocks, name: string): Promise<(() => void) | undefined> {
  return new Promise((resolve) => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((done) => {
      release = done;
    });
    locks
      .request(name, { mode: 'exclusive', ifAvailable: true }, (lock) => {
        if (lock === null) {
          resolve(undefined);
          return Promise.resolve();
        }
        resolve(release);
        return held;
      })
      .catch(() => resolve(undefined));
  });
}

/**
 * The teams of `teamIds` another tab holds: those whose `teamLockName` has more holders than this
 * tab's own (`own` is the set of teams this tab holds shared, so it holds each 0 or 1 times and
 * never needs its client id). `undefined` when unknown: `query` is missing or rejects.
 *
 * It reads a snapshot and takes no lock, so it can't make another tab's request wait, nor fail
 * against this tab's own hold, which a `tryHold` probe would. The snapshot can be stale: it only
 * feeds the plan, and removal still takes the team's exclusive lock with `ifAvailable`
 * (SPEC-021 §5.4 item 4).
 */
export async function teamsHeldElsewhere(
  locks: ReplicaLocks,
  replica: string,
  teamIds: readonly string[],
  own: ReadonlySet<string>,
): Promise<Set<string> | undefined> {
  if (locks.query === undefined) return undefined;
  // Anything the snapshot can't be read as, an entry included, is "unknown": a team must never
  // look free because a lock couldn't be read.
  try {
    const snapshot: unknown = await locks.query();
    const held = typeof snapshot === 'object' && snapshot !== null ? readHeld(snapshot) : undefined;
    if (held === undefined) return undefined;
    const holders = new Map<string, number>();
    for (const entry of held) {
      const name: unknown =
        typeof entry === 'object' && entry !== null && 'name' in entry ? entry.name : undefined;
      // An entry that can't be read might be a holder of any team: the answer is unknown.
      if (typeof name !== 'string') return undefined;
      holders.set(name, (holders.get(name) ?? 0) + 1);
    }
    return new Set(
      teamIds.filter(
        (team) => (holders.get(teamLockName(replica, team)) ?? 0) > (own.has(team) ? 1 : 0),
      ),
    );
  } catch {
    return undefined;
  }
}

/** The `held` array of a `query()` snapshot, or `undefined` when it is not one. */
function readHeld(snapshot: object): readonly unknown[] | undefined {
  const held: unknown = 'held' in snapshot ? snapshot.held : undefined;
  return Array.isArray(held) ? held : undefined;
}
