import type { LockMode, ReplicaLocks } from '../../src/locks.js';

interface Held {
  readonly name: string;
  readonly mode: LockMode;
  readonly tab: string;
}

interface Waiting {
  readonly name: string;
  readonly mode: LockMode;
  readonly tab: string;
  readonly run: () => void;
}

const aborted = () => new DOMException('The request was aborted.', 'AbortError');

/**
 * Web Locks shared by the tabs of one browser profile (SPEC-002 E5): shared locks together,
 * exclusive ones alone, granted in request order; `ifAvailable` answers `null` at once when the
 * lock is taken. Enough for the team locks of PLAN-011 S4c (`surface-team:<id>`).
 */
export class FakeLocks {
  readonly held: Held[] = [];
  readonly #waiting: Waiting[] = [];
  readonly #dead = new Set<string>();
  /**
   * What `query` does for every tab (PLAN-021 S10): answer with the held locks, reject, or be
   * missing, as in a browser without `navigator.locks.query()`. Read when called, so a test can
   * switch it after a tab got its locks.
   */
  queryMode: 'answer' | 'reject' | 'missing' = 'answer';
  /** How many times any tab called `query`. */
  queries = 0;
  /** While set, a lock stays held after its holder lets go, until the gate opens. */
  readonly #gates = new Map<string, Promise<void>>();

  /**
   * Make every release of tab `tab`'s lock `name` that starts from now on take time, as a real
   * browser's does: the lock stays held (and blocks the next request) until the returned function
   * opens the gate. An aborted request still waiting rejects late in the same way. Other locks and
   * tabs, and a test that never calls it, are unchanged: with no gate nothing is awaited.
   */
  delayReleases(tab: string, name: string): () => void {
    const key = `${tab}|${name}`;
    let open: () => void = () => undefined;
    this.#gates.set(
      key,
      new Promise<void>((resolve) => {
        open = () => {
          this.#gates.delete(key);
          resolve();
        };
      }),
    );
    return open;
  }

  /** The `navigator.locks` of tab `tab`. */
  forTab(tab: string): ReplicaLocks {
    const queryMode = () => this.queryMode;
    const query = () => this.#query();
    return {
      request: (name, options, callback) => this.#request(tab, name, options, callback),
      // A getter, so `queryMode` applies to a tab that already has its locks.
      get query() {
        return queryMode() === 'missing' ? undefined : query;
      },
    };
  }

  /** Every held lock of every tab, as `navigator.locks.query()` lists them. */
  #query(): Promise<{ held: { name: string; mode: LockMode }[] }> {
    this.queries += 1;
    if (this.queryMode === 'reject') return Promise.reject(new Error('Locks are not readable.'));
    return Promise.resolve({ held: this.held.map(({ name, mode }) => ({ name, mode })) });
  }

  /**
   * The tab died: the browser drops its waiting requests and frees every lock it held (their
   * callbacks never settle).
   */
  kill(tab: string): void {
    // Its code may still run on (a promise that never settles stops it only where awaited):
    // nothing more is granted to it.
    this.#dead.add(tab);
    for (let i = this.#waiting.length - 1; i >= 0; i -= 1) {
      if (this.#waiting[i]?.tab === tab) this.#waiting.splice(i, 1);
    }
    for (const held of this.held.filter((h) => h.tab === tab)) this.#release(held);
  }

  /** Who holds `name`, and how. */
  holders(name: string): { tab: string; mode: LockMode }[] {
    return this.held.filter((h) => h.name === name).map(({ tab, mode }) => ({ tab, mode }));
  }

  /** How many requests for `name` wait. */
  waiting(name: string): number {
    return this.#waiting.filter((w) => w.name === name).length;
  }

  #request<T>(
    tab: string,
    name: string,
    options: { mode: LockMode; signal?: AbortSignal; ifAvailable?: boolean },
    callback: (lock: unknown) => Promise<T>,
  ): Promise<T> {
    if (this.#dead.has(tab)) return new Promise<T>(() => undefined);
    return new Promise<T>((resolve, reject) => {
      const run = () => {
        const held: Held = { name, mode: options.mode, tab };
        this.held.push(held);
        callback({ name, mode: options.mode }).then(
          (value) => {
            this.#afterGate(tab, name, () => {
              this.#release(held);
              resolve(value);
            });
          },
          (error: unknown) => {
            this.#afterGate(tab, name, () => {
              this.#release(held);
              reject(error instanceof Error ? error : new Error(String(error)));
            });
          },
        );
      };
      if (options.signal?.aborted === true) {
        reject(aborted());
        return;
      }
      const free =
        this.#grantable(name, options.mode) && !this.#waiting.some((w) => w.name === name);
      if (free) run();
      else if (options.ifAvailable) callback(null).then(resolve, reject);
      else {
        const waiting: Waiting = { name, mode: options.mode, tab, run };
        this.#waiting.push(waiting);
        // As Web Locks: aborting a request still waiting rejects it with an AbortError.
        options.signal?.addEventListener('abort', () => {
          const at = this.#waiting.indexOf(waiting);
          if (at < 0) return;
          this.#waiting.splice(at, 1);
          this.#afterGate(tab, name, () => reject(aborted()));
        });
      }
    });
  }

  /** Run `then` now, or once the gate of this tab's lock `name` opens (no extra turn without one). */
  #afterGate(tab: string, name: string, then: () => void): void {
    const gate = this.#gates.get(`${tab}|${name}`);
    if (gate === undefined) then();
    else void gate.then(then);
  }

  #grantable(name: string, mode: LockMode): boolean {
    const holders = this.held.filter((h) => h.name === name);
    return holders.length === 0 || (mode === 'shared' && holders.every((h) => h.mode === 'shared'));
  }

  #release(held: Held): void {
    const at = this.held.indexOf(held);
    if (at >= 0) this.held.splice(at, 1);
    for (let i = 0; i < this.#waiting.length;) {
      const next = this.#waiting[i];
      if (next === undefined) break;
      // Request order per name: a waiting request blocks later ones on the same name.
      const earlier = this.#waiting.slice(0, i).some((w) => w.name === next.name);
      if (!earlier && this.#grantable(next.name, next.mode)) {
        this.#waiting.splice(i, 1);
        next.run();
      } else i += 1;
    }
  }
}
