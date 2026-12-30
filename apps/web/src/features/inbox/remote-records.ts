// What the server said about rows whose issue or project isn't on the device (SPEC-040 §7): kept in
// memory only, one cache per store, shared by the Inbox page and the sidebar's count. A row the
// server leaves out is one the person can't see.
import type { SyncStore } from '@surface/sync-client';
import { onReplicaReload } from '../../app/replica-reload.js';
import { observable, runInAction } from 'mobx';
import type { InboxApi, ListedNotification } from './inbox-api.js';
import type { InboxRecord } from './inbox-model.js';

const CHUNK = 100;

export interface Wanted {
  readonly id: string;
  /** Changes when the row does, so it is asked again. */
  readonly stamp: string;
}

function recordOf(node: ListedNotification): InboxRecord {
  if (node.issue !== null) {
    const { identifier, teamKey, title, status } = node.issue;
    return { kind: 'issue', identifier, teamKey, title, status, local: false };
  }
  if (node.project !== null) return { kind: 'project', name: node.project.name, local: false };
  if (node.document !== null) return { kind: 'document', title: node.document.title, local: false };
  return { kind: 'hidden' };
}

export class RemoteRecords {
  readonly #records = observable.map<
    string,
    { readonly stamp: string; readonly record: InboxRecord }
  >({}, { deep: false });
  readonly #failed = observable.box(false);
  /** Bumped to ask for everything again. */
  readonly #round = observable.box(0);
  readonly #asking = new Set<string>();

  get(id: string): InboxRecord | undefined {
    return this.#records.get(id)?.record;
  }

  /** Changes on each "ask again", so whoever asks can tell. */
  get round(): number {
    return this.#round.get();
  }

  get failed(): boolean {
    return this.#failed.get();
  }

  /** The rows of `wanted` not answered for their stamp in this round. */
  missing(wanted: readonly Wanted[]): Wanted[] {
    const round = this.#round.get();
    return wanted.filter((row) => this.#records.get(row.id)?.stamp !== `${row.stamp}:${round}`);
  }

  /** Asks again, keeping what is shown until the answers come (window focus, "Try again"). */
  refresh(): void {
    runInAction(() => {
      this.#failed.set(false);
      this.#round.set(this.#round.get() + 1);
    });
  }

  /** Drops every answer and asks again. */
  drop(): void {
    this.#asking.clear();
    runInAction(() => {
      this.#records.clear();
      this.#failed.set(false);
      this.#round.set(this.#round.get() + 1);
    });
  }

  async load(wanted: readonly Wanted[], api: InboxApi): Promise<void> {
    const round = this.#round.get();
    // Per round: "ask again" must not wait for a request already on its way.
    const key = (id: string) => `${round} ${id}`;
    const ask = this.missing(wanted).filter((row) => !this.#asking.has(key(row.id)));
    for (const row of ask) this.#asking.add(key(row.id));
    for (let at = 0; at < ask.length; at += CHUNK) {
      const chunk = ask.slice(at, at + CHUNK);
      const answer = await api.list(chunk.map((row) => row.id));
      for (const row of chunk) this.#asking.delete(key(row.id));
      // A newer round asks for these itself.
      if (round !== this.#round.get()) return;
      runInAction(() => {
        if (!answer.ok) {
          this.#failed.set(true);
          return;
        }
        this.#failed.set(false);
        const byId = new Map(answer.result.nodes.map((node) => [node.id, node]));
        for (const row of chunk) {
          const node = byId.get(row.id);
          this.#records.set(row.id, {
            stamp: `${row.stamp}:${round}`,
            record: node === undefined ? { kind: 'hidden' } : recordOf(node),
          });
        }
      });
    }
  }

  /** E-13: once the device holds a row's record, what the server said before is dropped. */
  forget(id: string): void {
    if (this.#records.has(id)) runInAction(() => this.#records.delete(id));
  }
}

const caches = new WeakMap<object, RemoteRecords>();

export function remoteRecordsFor(store: Pick<SyncStore, 'status'>): RemoteRecords {
  let cache = caches.get(store);
  if (cache === undefined) {
    const made = new RemoteRecords();
    onReplicaReload(store, () => {
      made.drop();
    });
    cache = made;
    caches.set(store, cache);
  }
  return cache;
}
