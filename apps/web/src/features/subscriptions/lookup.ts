// The followed issues the device doesn't hold, from `issue.lookup` (SPEC-040 §6, §7): kept in memory
// only, one cache per store. A read, so it doesn't go through the mutation queue. An id the server
// leaves out is one the person can't see.
import type { SyncStore } from '@surface/sync-client';
import { onReplicaReload } from '../../app/replica-reload.js';
import { issueLookup, ISSUE_LOOKUP_LIMIT, type IssueSummary } from '@surface/operations';
import { observable, runInAction } from 'mobx';
import { createContext, useContext } from 'react';
import { csrfFetch } from '../../app/http.js';
import { postOperation, type OperationAnswer } from '../files/operation.js';

export interface LookupApi {
  /** At most 100 ids. */
  lookup(
    ids: readonly string[],
  ): Promise<OperationAnswer<{ readonly issues: readonly IssueSummary[] }>>;
}

export const LookupApiContext = createContext<LookupApi | null>(null);

// Built on first use, so rendering in tests never touches `window`.
let cached: LookupApi | undefined;
const browserApi = (): LookupApi => {
  const send = csrfFetch(
    (url, init) => window.fetch(url, init),
    () => document.cookie,
  );
  return (cached ??= {
    lookup: (ids) => postOperation(send, issueLookup, { issues: [...ids] }),
  });
};
const lazy: LookupApi = { lookup: (ids) => browserApi().lookup(ids) };

export function useLookupApi(): LookupApi {
  return useContext(LookupApiContext) ?? lazy;
}

export class LookedUp {
  /** Null: asked, and not given. */
  readonly #issues = observable.map<
    string,
    { readonly round: number; readonly issue: IssueSummary | null }
  >({}, { deep: false });
  readonly #failed = observable.box(false);
  readonly #round = observable.box(0);
  readonly #asking = new Set<string>();

  get(id: string): IssueSummary | null | undefined {
    return this.#issues.get(id)?.issue;
  }

  get round(): number {
    return this.#round.get();
  }

  get failed(): boolean {
    return this.#failed.get();
  }

  missing(ids: readonly string[]): string[] {
    const round = this.#round.get();
    return ids.filter((id) => this.#issues.get(id)?.round !== round);
  }

  /** Asks again, keeping what is shown until the answers come. */
  refresh(): void {
    runInAction(() => {
      this.#failed.set(false);
      this.#round.set(this.#round.get() + 1);
    });
  }

  /** Drops every answer and asks again. */
  forget(): void {
    this.#asking.clear();
    runInAction(() => {
      this.#issues.clear();
      this.#failed.set(false);
      this.#round.set(this.#round.get() + 1);
    });
  }

  async load(ids: readonly string[], api: LookupApi): Promise<void> {
    const round = this.#round.get();
    const key = (id: string) => `${round} ${id}`;
    const ask = this.missing(ids).filter((id) => !this.#asking.has(key(id)));
    for (const id of ask) this.#asking.add(key(id));
    for (let at = 0; at < ask.length; at += ISSUE_LOOKUP_LIMIT) {
      const chunk = ask.slice(at, at + ISSUE_LOOKUP_LIMIT);
      const answer = await api.lookup(chunk);
      for (const id of chunk) this.#asking.delete(key(id));
      if (round !== this.#round.get()) return;
      runInAction(() => {
        if (!answer.ok) {
          this.#failed.set(true);
          return;
        }
        this.#failed.set(false);
        const byId = new Map(answer.result.issues.map((issue) => [issue.id, issue]));
        for (const id of chunk) this.#issues.set(id, { round, issue: byId.get(id) ?? null });
      });
    }
  }
}

const caches = new WeakMap<object, LookedUp>();

export function lookedUpFor(store: Pick<SyncStore, 'status'>): LookedUp {
  let cache = caches.get(store);
  if (cache === undefined) {
    const made = new LookedUp();
    onReplicaReload(store, () => {
      made.forget();
    });
    cache = made;
    caches.set(store, cache);
  }
  return cache;
}
