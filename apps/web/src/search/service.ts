// The main thread's side of search (SPEC-023 §4.1): it copies the replica into the worker's index
// and asks it questions. The first copy is chunked so no task runs long; after that every change
// the pool reports is sent in a microtask, or before the next question, whichever is first. A
// row that leaves the replica leaves the index with it, at once (E5, AC-10); other changes go
// through the same short slices as the first copy. A worker that fails is replaced once, then
// search says it is unavailable. Memory only.
import type { ReadonlyPool } from '@surface/sync-client';
import { docOf, INDEXED_MODELS } from './docs.js';
import {
  EMPTY_RESULT,
  type DocKey,
  type SearchDoc,
  type SearchKind,
  type SearchOptions,
  type SearchResult,
  type ToWorker,
} from './types.js';
import type { SearchWorker } from './worker-factory.js';

/** How long one build task may run before it yields. */
const CHUNK_MS = 4;

export interface SearchServiceDeps {
  readonly now?: () => number;
  /** Runs `run` in a later task. */
  readonly later?: (run: () => void) => void;
}

const KIND_OF = new Map(INDEXED_MODELS.map((entry) => [entry.model, entry.kind]));

type Item = readonly [model: string, kind: SearchKind, id: string];

export class SearchService {
  readonly #pool: ReadonlyPool;
  readonly #make: () => SearchWorker | null;
  readonly #now: () => number;
  readonly #later: (run: () => void) => void;
  /** Rows the pool reported, by model, not yet looked at. */
  readonly #dirty = new Map<string, Set<string>>();
  /** Rows waiting for a slice; `#head` is the next, `#keys` stops a row queuing twice. */
  #queue: Item[] = [];
  #head = 0;
  readonly #keys = new Set<string>();
  /** What the worker was last sent, to skip changes that don't show in the index. */
  readonly #sent = new Map<SearchKind, Map<string, string>>();
  /** What issue entries take from teams and statuses: only a change here is worth a rescan. */
  readonly #teams = new Map<string, string>();
  readonly #statuses = new Map<string, string>();
  readonly #waiting = new Map<number, (result: SearchResult) => void>();
  readonly #listeners = new Set<() => void>();
  readonly #unlisten: () => void;
  #worker: SearchWorker | undefined;
  #failures = 0;
  #building = true;
  #scheduled = false;
  #sliceDue = false;
  #disposed = false;
  #next = 0;
  #version = 0;
  unavailable = false;

  constructor(pool: ReadonlyPool, make: () => SearchWorker | null, deps: SearchServiceDeps = {}) {
    this.#pool = pool;
    this.#make = make;
    this.#now = deps.now ?? (() => performance.now());
    this.#later = deps.later ?? ((run) => setTimeout(run, 0));
    this.#unlisten = pool.onRowChange((model, id) => {
      this.#note(model, id);
    });
    this.#queueAll();
    this.#start();
    this.#schedule();
  }

  /** Changes after each send, so an open list asks again. */
  get version(): number {
    return this.#version;
  }

  /** Rows are still on their way in, so an answer may miss some. */
  get incomplete(): boolean {
    if (this.unavailable) return false;
    return this.#building || this.#head < this.#queue.length;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  query(text: string, options: SearchOptions): Promise<SearchResult> {
    if (this.#disposed || this.unavailable) return Promise.resolve(EMPTY_RESULT);
    this.flush();
    const id = ++this.#next;
    return new Promise((resolve) => {
      this.#waiting.set(id, resolve);
      this.#post({ type: 'query', id, text, options });
    });
  }

  /** Takes in every noted change: removals now, the rest as far as one slice reaches. */
  flush(): void {
    this.#scheduled = false;
    if (this.#disposed || this.unavailable || this.#dirty.size === 0) return;
    const removes: DocKey[] = [];
    this.#expand(removes);
    let queued = false;
    for (const [model, ids] of this.#dirty) {
      const kind = KIND_OF.get(model);
      if (kind === undefined) continue;
      for (const id of ids) {
        if (this.#pool.get(model, id) === undefined) this.#forget(kind, id, removes);
        else {
          this.#enqueue(model, kind, id);
          queued = true;
        }
      }
    }
    this.#dirty.clear();
    this.#send([], removes);
    if (queued) this.#drain();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#stop();
  }

  #stop(): void {
    this.#unlisten();
    this.#dirty.clear();
    this.#clearQueue();
    this.#sent.clear();
    this.#settle();
    this.#worker?.terminate();
    this.#worker = undefined;
  }

  #settle(): void {
    for (const resolve of this.#waiting.values()) resolve(EMPTY_RESULT);
    this.#waiting.clear();
  }

  #start(): void {
    let worker: SearchWorker | null = null;
    try {
      worker = this.#make();
      if (worker !== null) {
        const own = worker;
        this.#worker = own;
        own.listen(
          (message) => {
            this.#waiting.get(message.id)?.(message.result);
            this.#waiting.delete(message.id);
          },
          () => {
            this.#fail(own);
          },
        );
        return;
      }
    } catch {
      this.#worker = worker ?? undefined;
      this.#fail(this.#worker);
      return;
    }
    // No workers here at all: trying again would not help.
    this.#failures = 1;
    this.#worker = undefined;
    this.#fail(undefined);
  }

  /** One fresh worker with everything sent again; a second failure ends search. */
  #fail(worker: SearchWorker | undefined): void {
    if (this.#disposed || this.unavailable || worker !== this.#worker) return;
    worker?.terminate();
    this.#worker = undefined;
    this.#failures += 1;
    if (this.#failures > 1) {
      this.unavailable = true;
      this.#stop();
    } else {
      this.#settle();
      this.#sent.clear();
      this.#dirty.clear();
      this.#queueAll();
      this.#start();
      this.#schedule();
    }
    this.#changed();
  }

  #post(message: ToWorker): void {
    const worker = this.#worker;
    try {
      worker?.post(message);
    } catch {
      this.#fail(worker);
    }
  }

  /** Only ids are read here; each row is read in its slice, so one gone by then is never sent. */
  #queueAll(): void {
    this.#clearQueue();
    this.#building = true;
    const known = new Set(this.#pool.models.map((m) => m.name));
    for (const { model, kind } of INDEXED_MODELS) {
      if (!known.has(model)) continue;
      for (const row of this.#pool.all(model)) this.#enqueue(model, kind, row.id);
    }
    for (const [model, state] of [
      ['Team', this.#teams],
      ['WorkflowStatus', this.#statuses],
    ] as const) {
      state.clear();
      if (!known.has(model)) continue;
      for (const row of this.#pool.all(model)) state.set(row.id, this.#shownBy(model, row.id));
    }
  }

  #enqueue(model: string, kind: SearchKind, id: string): void {
    const key = `${model}:${id}`;
    if (this.#keys.has(key)) return;
    this.#keys.add(key);
    this.#queue.push([model, kind, id]);
  }

  #clearQueue(): void {
    this.#queue = [];
    this.#head = 0;
    this.#keys.clear();
  }

  #mark(model: string, id: string): void {
    let ids = this.#dirty.get(model);
    if (ids === undefined) this.#dirty.set(model, (ids = new Set()));
    ids.add(id);
  }

  #note(model: string, id: string): void {
    // A status is not indexed, but its category shows in its issues' entries.
    if (!KIND_OF.has(model) && model !== 'WorkflowStatus') return;
    this.#mark(model, id);
    if (this.#scheduled) return;
    this.#scheduled = true;
    queueMicrotask(() => {
      this.flush();
    });
  }

  /** The part of a team or status that its issues' entries show; '' once it is gone. */
  #shownBy(model: 'Team' | 'WorkflowStatus', id: string): string {
    const row = this.#pool.get(model, id);
    if (row === undefined) return '';
    const fields = row as unknown as { key?: string; category?: string };
    return model === 'Team'
      ? `${fields.key ?? ''}|${String(row.$archived)}`
      : (fields.category ?? '');
  }

  /** A team, status or label group shows in other rows' entries: look at those again. */
  #expand(removes: DocKey[]): void {
    for (const [model, field, state] of [
      ['Team', 'teamId', this.#teams],
      ['WorkflowStatus', 'statusId', this.#statuses],
    ] as const) {
      for (const id of this.#dirty.get(model) ?? []) {
        const now = this.#shownBy(model, id);
        if ((state.get(id) ?? '') === now) continue;
        state.set(id, now);
        // A team that left or was archived takes its issues out of the index at once.
        const gone = model === 'Team' && (now === '' || now.endsWith('|true'));
        for (const row of this.#pool.findBy('Issue', field, id)) {
          if (gone) this.#forget('issue', row.id, removes);
          else this.#mark('Issue', row.id);
        }
      }
    }
    this.#dirty.delete('WorkflowStatus');
    for (const id of this.#dirty.get('Label') ?? []) {
      for (const child of this.#pool.findBy('Label', 'parentId', id)) {
        this.#mark('Label', child.id);
      }
    }
  }

  #forget(kind: SearchKind, id: string, removes: DocKey[]): void {
    if (this.#sent.get(kind)?.delete(id) === true) removes.push({ kind, id });
  }

  #collect(kind: SearchKind, id: string, upserts: SearchDoc[], removes: DocKey[]): void {
    const doc = docOf(this.#pool, kind, id);
    if (doc === undefined) {
      this.#forget(kind, id, removes);
      return;
    }
    let sent = this.#sent.get(kind);
    if (sent === undefined) this.#sent.set(kind, (sent = new Map<string, string>()));
    const signature = JSON.stringify(doc);
    if (sent.get(id) === signature) return;
    sent.set(id, signature);
    upserts.push(doc);
  }

  #send(upserts: readonly SearchDoc[], removes: readonly DocKey[]): void {
    if (upserts.length === 0 && removes.length === 0) return;
    this.#post({ type: 'apply', upserts, removes });
    this.#changed();
  }

  #changed(): void {
    this.#version += 1;
    for (const listener of [...this.#listeners]) listener();
  }

  #schedule(): void {
    if (this.#sliceDue || this.#disposed || this.unavailable) return;
    this.#sliceDue = true;
    this.#later(() => {
      this.#sliceDue = false;
      const was = this.incomplete;
      this.#drain();
      // Listeners showing "indexing" hear the end even when the last slice sent nothing.
      if (was && !this.incomplete) this.#changed();
    });
  }

  /** One slice of the queue; the rest is left for a later task. */
  #drain(): void {
    if (this.#disposed || this.unavailable) return;
    const upserts: SearchDoc[] = [];
    const removes: DocKey[] = [];
    const start = this.#now();
    for (let item = this.#queue[this.#head]; item !== undefined; item = this.#queue[this.#head]) {
      const [model, kind, id] = item;
      this.#head += 1;
      this.#keys.delete(`${model}:${id}`);
      this.#collect(kind, id, upserts, removes);
      if (this.#now() - start >= CHUNK_MS) break;
    }
    const done = this.#head >= this.#queue.length;
    if (done) this.#clearQueue();
    const built = done && this.#building;
    if (built) this.#building = false;
    this.#send(upserts, removes);
    if (built) {
      this.#post({ type: 'built' });
      this.#changed();
    }
    if (!done) this.#schedule();
  }
}
