// The last status read, shared by the System page and the dot in the settings navigation
// (SPEC-072 §7), so the dot goes as soon as the page sees the backups recover.
import { LOAD_FAILED } from './status.js';
import type { SystemApi, SystemStatus } from './system-api.js';

export type SystemView = {
  readonly status: SystemStatus | null;
  readonly error: string | null;
  /** When `status` was read: what "3 hours ago" counts from. */
  readonly readAt: number;
};

const EMPTY: SystemView = { status: null, error: null, readAt: 0 };

export class SystemStore {
  #view: SystemView = EMPTY;
  #latest = 0;
  readonly #listeners = new Set<() => void>();

  constructor(private readonly api: Pick<SystemApi, 'get'>) {}

  view = (): SystemView => this.#view;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /** A later load wins over an earlier one; a failed load keeps what was read before. */
  load = async (): Promise<void> => {
    const turn = ++this.#latest;
    const answer = await this.api.get();
    if (turn !== this.#latest) return;
    this.#view = answer.ok
      ? { status: answer.result, error: null, readAt: Date.now() }
      : { ...this.#view, error: LOAD_FAILED };
    for (const listener of this.#listeners) listener();
  };
}

const stores = new WeakMap<object, SystemStore>();

export function systemStore(api: SystemApi): SystemStore {
  let store = stores.get(api);
  if (!store) stores.set(api, (store = new SystemStore(api)));
  return store;
}
