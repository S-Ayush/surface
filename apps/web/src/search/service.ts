// The main thread's side of search (SPEC-023 §4.1): it copies the replica into the worker's index
// and asks it questions. The first copy is chunked so no task runs long; after that every change
// the pool reports is sent in a microtask, or before the next question, whichever is first. A
// row that leaves the replica leaves the index with it (E5, AC-10). Memory only.
import type { ReadonlyPool } from '@surface/sync-client';
import { docOf, INDEXED_MODELS } from './docs.js';
import {
  EMPTY_RESULT,
  type DocKey,
  type SearchDoc,
  type SearchKind,
  type SearchOptions,
  type SearchResult,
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

export class SearchService {
  readonly #pool: ReadonlyPool;
  readonly #worker: SearchWorker;
  readonly #now: () => number;
  readonly #later: (run: () => void) => void;
  /** Rows to look at again, by model. */
  readonly #dirty = new Map<string, Set<string>>();
  /** What the worker was last sent, to skip changes that don't show in the index. */
  readonly #sent = new Map<SearchKind, Map<string, string>>();
  readonly #waiting = new Map<number, (result: SearchResult) => void>();
  readonly #listeners = new Set<() => void>();
  readonly #unlisten: () => void;
  #queued: [string, SearchKind, string][] = [];
  #scheduled = false;
  #disposed = false;
  #next = 0;
  #version = 0;
  building = true;

  constructor(pool: ReadonlyPool, worker: SearchWorker, deps: SearchServiceDeps = {}) {
    this.#pool = pool;
    this.#worker = worker;
    this.#now = deps.now ?? (() => performance.now());
    this.#later = deps.later ?? ((run) => setTimeout(run, 0));
    worker.listen((message) => {
      this.#waiting.get(message.id)?.(message.result);
      this.#waiting.delete(message.id);
    });
    this.#unlisten = pool.onRowChange((model, id) => {
      this.#note(model, id);
    });
    // Only the ids are read here; each row is read when its chunk runs, so one gone by then is
    // never sent.
    const known = new Set(pool.models.map((m) => m.name));
    for (const { model, kind } of INDEXED_MODELS) {
      if (!known.has(model)) continue;
      for (const row of pool.all(model)) this.#queued.push([model, kind, row.id]);
    }
    this.#queued.reverse();
    this.#later(() => {
      this.#build();
    });
  }

  /** Changes after each send, so an open list asks again. */
  get version(): number {
    return this.#version;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  query(text: string, options: SearchOptions): Promise<SearchResult> {
    if (this.#disposed) return Promise.resolve(EMPTY_RESULT);
    this.flush();
    const id = ++this.#next;
    return new Promise((resolve) => {
      this.#waiting.set(id, resolve);
      this.#worker.post({ type: 'query', id, text, options });
    });
  }

  /** Sends every noted change now. */
  flush(): void {
    this.#scheduled = false;
    if (this.#disposed || this.#dirty.size === 0) return;
    this.#expand();
    const upserts: SearchDoc[] = [];
    const removes: DocKey[] = [];
    for (const [model, ids] of this.#dirty) {
      const kind = KIND_OF.get(model);
      if (kind === undefined) continue;
      for (const id of ids) this.#collect(kind, id, upserts, removes);
    }
    this.#dirty.clear();
    this.#send(upserts, removes);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#unlisten();
    this.#dirty.clear();
    this.#queued = [];
    this.#sent.clear();
    for (const resolve of this.#waiting.values()) resolve(EMPTY_RESULT);
    this.#waiting.clear();
    this.#worker.terminate();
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

  /** A team, status or label group shows in other rows' entries: look at those again. */
  #expand(): void {
    const teams = this.#dirty.get('Team');
    const statuses = this.#dirty.get('WorkflowStatus');
    const labels = this.#dirty.get('Label');
    this.#dirty.delete('WorkflowStatus');
    const issues = this.#sent.get('issue');
    if ((teams || statuses) && issues) {
      for (const row of this.#pool.all('Issue')) {
        const { teamId, statusId } = row as unknown as { teamId: string; statusId: string };
        if (teams?.has(teamId) === true || statuses?.has(statusId) === true) {
          this.#mark('Issue', row.id);
        }
      }
    }
    if (labels && this.#sent.has('label')) {
      for (const id of [...labels]) {
        for (const child of this.#pool.findBy('Label', 'parentId', id)) {
          this.#mark('Label', child.id);
        }
      }
    }
  }

  #collect(kind: SearchKind, id: string, upserts: SearchDoc[], removes: DocKey[]): void {
    let sent = this.#sent.get(kind);
    if (sent === undefined) this.#sent.set(kind, (sent = new Map<string, string>()));
    const doc = docOf(this.#pool, kind, id);
    if (doc === undefined) {
      if (sent.delete(id)) removes.push({ kind, id });
      return;
    }
    const signature = JSON.stringify(doc);
    if (sent.get(id) === signature) return;
    sent.set(id, signature);
    upserts.push(doc);
  }

  #send(upserts: readonly SearchDoc[], removes: readonly DocKey[]): void {
    if (upserts.length === 0 && removes.length === 0) return;
    this.#worker.post({ type: 'apply', upserts, removes });
    this.#changed();
  }

  #changed(): void {
    this.#version += 1;
    for (const listener of [...this.#listeners]) listener();
  }

  #build(): void {
    if (this.#disposed) return;
    const upserts: SearchDoc[] = [];
    const removes: DocKey[] = [];
    const start = this.#now();
    let item = this.#queued.pop();
    while (item !== undefined) {
      this.#collect(item[1], item[2], upserts, removes);
      if (this.#now() - start >= CHUNK_MS) break;
      item = this.#queued.pop();
    }
    this.#send(upserts, removes);
    if (this.#queued.length > 0) {
      this.#later(() => {
        this.#build();
      });
      return;
    }
    this.building = false;
    this.#worker.post({ type: 'built' });
    this.#changed();
  }
}
